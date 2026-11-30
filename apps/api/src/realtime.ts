import type { Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';
import { z } from 'zod';
import { defaultNotifications, guestIdentifier, roomInput, screenIdInput, screenStartedInput, sendInput, reactionInput, quickReactionInput, voiceJoin, voiceMember, voiceSignal, type Ack, type ClientEvents, type ServerEvents, type Guest } from '@junction/shared';
import { authenticate, livingRelationship } from './auth.js';
import { config, log, origins } from './config.js';
import { AppError, forbidden, problem } from './errors.js';
import { type PresenceService } from './presence.js';
import { joinRoom, leaveRoom, requireMembership, sendMessage, toggleReaction } from './rooms.js';
import { createVoice } from './voice.js';
import { createMatching } from './matching.js';
import { requireVoice } from './ice.js';
import { blockedGuests } from './social.js';
import { requireVoiceAccess } from './moderation.js';
import { createRetention } from './retention.js';
import { isConversation } from './room-access.js';
import { Friendships, Guests, Junctions, Memberships } from './models.js';
import { requireFriend } from './conversations.js';

export const channel = (roomId: string) => 'room:' + roomId;
const userChannel = (id: string) => 'guest:' + id;
type SocketData = { guest: Guest; expiresAt: number; sessionId: string; token: string };

export function realtime(server: HttpServer, presence: PresenceService) {
  const io = new Server<ClientEvents, ServerEvents, Record<string, never>, SocketData>(server, {
    cors: { origin: [...origins], credentials: true },
    allowRequest: (req, done) => done(null, !req.headers.origin || origins.has(req.headers.origin)),
    maxHttpBufferSize: 16384,
  });
  const retention = createRetention(presence, (roomId, generation) => io.to(channel(roomId)).emit('room:reset', { roomId, generation }));
  const reservations = new Map<string, Map<string, number>>();
  function seat(roomId: string, guestId: string, capacity: number) {
    const active = new Set(presence.participants(roomId).map(guest => guest.guestId));
    const pending = reservations.get(roomId) ?? new Map<string, number>();
    for (const [id, deadline] of pending) if (deadline <= Date.now() || active.has(id)) pending.delete(id);
    if (!active.has(guestId) && !pending.has(guestId) && active.size + pending.size >= capacity) {
      throw new AppError(409, 'ROOM_FULL', 'This room is full. Try again when a spot opens.');
    }
    return pending;
  }
  const admit = (roomId: string, guestId: string, access: { password?: string; invite?: string }) => retention.run(roomId, async () => {
    let pending: Map<string, number> | undefined;
    await joinRoom(roomId, guestId, access, capacity => { pending = seat(roomId, guestId, capacity); });
    if (pending && !pending.has(guestId) && !presence.participants(roomId).some(person => person.guestId === guestId)) {
      const reserved = pending;
      reserved.set(guestId, Date.now() + 15_000);
      reservations.set(roomId, reserved);
      const timer = setTimeout(() => {
        if ((reserved.get(guestId) ?? 0) <= Date.now()) reserved.delete(guestId);
        if (!reserved.size && reservations.get(roomId) === reserved) reservations.delete(roomId);
      }, 15_050);
      timer.unref();
    }
  });
  const voice = createVoice({
    peers: config.WEBRTC_MAX_PEERS_PER_ROOM, spaces: config.WEBRTC_MAX_SPACES_PER_JUNCTION,
    total: config.WEBRTC_MAX_PARTICIPANTS, timeoutMs: config.WEBRTC_CONNECTION_TIMEOUT_MS,
    reactionCooldownMs: config.WEBRTC_REACTION_COOLDOWN_MS,
  }, {
    snapshot: (id, state) => io.to(id).emit('webrtc:peers', state),
    reaction: (id, event) => io.to(id).emit('room:quick-reaction', event),
    revoked: (id, state) => io.to(id).emit('webrtc:revoked', state),
    rosterChanged: roomId => broadcast(roomId),
  });
  const matching = createMatching((id, state) => io.to(id).emit('match:state', state), voice.endMatch);
  let blockRevision = 0;
  async function currentBlocks(guestId: string) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const revision = blockRevision;
      const denied = await blockedGuests(guestId);
      if (revision === blockRevision) return denied;
    }
    throw new AppError(409, 'SOCIAL_CHANGED', 'Voice access changed. Please retry.');
  }
  const roomRoster = (roomId: string) => ({ roomId, participants: presence.participants(roomId), voiceGuestIds: voice.participants(roomId) });
  const broadcast = (roomId: string) => io.to(channel(roomId)).emit('room:participants', roomRoster(roomId));
  const departed = (roomId: string, guest: Guest) => {
    io.to(channel(roomId)).emit('room:user-left', { roomId, guest });
    broadcast(roomId);
    return retention.left(roomId);
  };
  const accountUpdated = (guestId: string) => io.to(userChannel(guestId)).emit('account:updated');
  const updateProfile = (guest: Guest) => {
    const ownChannel = userChannel(guest.guestId);
    const sockets = [...(io.sockets.adapter.rooms.get(ownChannel) ?? [])]
      .flatMap(id => io.sockets.sockets.get(id) ?? []);
    if (sockets.some(socket => (socket.data.guest.settingsVersion ?? 0) > (guest.settingsVersion ?? 0))) return;
    voice.profile(guest);
    const roomIds = presence.update(guest);
    roomIds.forEach(broadcast);
    for (const socket of sockets) socket.data.guest = guest;
    io.to([ownChannel, ...roomIds.map(channel)]).emit('profile:updated', guest);
    accountUpdated(guest.guestId);
    void Promise.all([
      Friendships.find({ $or: [{ requesterId: guest.guestId }, { recipientId: guest.guestId }], blockedBy: { $size: 0 },
        status: { $in: ['pending', 'accepted'] }, $and: [livingRelationship()] }).select('requesterId recipientId').lean(),
      Junctions.find({ isActive: true, kind: { $in: ['direct', 'group'] }, memberIds: guest.guestId }).select('slug memberIds').lean(),
    ]).then(([friends, rooms]) => {
      const channels = friends.map(row => userChannel(row.requesterId === guest.guestId ? row.recipientId : row.requesterId));
      if (channels.length) io.to(channels).emit('social:updated');
      for (const room of rooms) if (room.memberIds?.length) changed(room.slug, room.memberIds);
    }).catch(() => log.warn('Profile refresh notification failed'));
  };
  const detachMembership = async (roomId: string, guest: Guest) => {
    reservations.get(roomId)?.delete(guest.guestId);
    const sockets = await io.in(userChannel(guest.guestId)).fetchSockets();
    let changed = false;
    for (const socket of sockets) {
      await socket.leave(channel(roomId));
      changed = presence.leave(socket.id, roomId) || changed;
    }
    matching.leaveRoom(guest.guestId, roomId);
    voice.revoke(guest.guestId, roomId, 'You left this Junction.');
    return changed;
  };
  const removeMembership = async (roomId: string, guest: Guest) => {
    if (await detachMembership(roomId, guest)) await departed(roomId, guest);
  };
  const leave = async (roomId: string, guest: Guest) => {
    const changed = await retention.run(roomId, async () => {
      await leaveRoom(roomId, guest.guestId);
      return detachMembership(roomId, guest);
    });
    if (changed) await departed(roomId, guest);
  };
  async function eject(roomId: string, guest: Guest) {
    io.to(userChannel(guest.guestId)).emit('room:removed', { roomId });
    await removeMembership(roomId, guest);
  }
  const changed = (roomId: string, ids: string[]) => io.to(ids.map(userChannel)).emit('conversation:changed', { roomId });
  async function notifyConversation(roomId: string, message?: Parameters<ServerEvents['message:new']>[0]) {
    const room = await Junctions.findOne({ slug: roomId, isActive: true, kind: { $in: ['direct', 'group'] } }).select('kind name memberIds').lean();
    if (!room?.memberIds?.length) return;
    changed(roomId, room.memberIds);
    if (!message) return;
    const recipients = room.memberIds.filter(id => id !== message.sender.guestId);
    const kind = room.kind === 'group' ? 'groupMessages' : 'privateMessages';
    const [accounts, receipts] = await Promise.all([
      Guests.find({ guestId: { $in: recipients }, sessionStatus: 'active' }).select('guestId notifications').lean(),
      Memberships.find({ roomId, userId: { $in: recipients } }).select('userId muted lastReadId').lean(),
    ]);
    const receiptByUser = new Map(receipts.map(receipt => [receipt.userId, receipt]));
    await Promise.all(accounts.map(async account => {
      const id = account.guestId;
      const receipt = receiptByUser.get(id);
      const settings = { ...defaultNotifications, ...account.notifications };
      if (settings.doNotDisturb || !settings[kind] || receipt?.muted || (receipt?.lastReadId ?? '') >= message.id) return;
      try { await requireMembership(roomId, id); } catch { return; }
      io.to(userChannel(id)).emit('notification:message', { id: message.id, roomId, kind, sender: message.sender,
        createdAt: message.createdAt, ...(kind === 'groupMessages' ? { groupName: room.name } : {}),
        ...(settings.messagePreviews ? { preview: [...message.content].slice(0, 140).join('') } : {}),
      });
    }));
  }
  const publish = async (event: 'message:new' | 'message:reaction' | 'message:updated', message: Parameters<ServerEvents['message:new']>[0]) => {
    const room = await Junctions.findOne({ slug: message.roomId, isActive: true }).select('kind visibility').lean();
    if (!room) return;
    if (room.visibility !== 'private' && !isConversation(room)) {
      io.to(channel(message.roomId)).emit(event, message);
      return;
    }
    const sockets = await io.in(channel(message.roomId)).fetchSockets();
    await Promise.all(sockets.map(async socket => {
      try { await requireMembership(message.roomId, socket.data.guest.guestId); }
      catch { return; }
      io.to(socket.id).emit(event, message);
    }));
  };
  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth.token;
      const { guest, expiresAt, sessionId } = await authenticate(token);
      socket.data = { guest, expiresAt, sessionId, token };
      next();
    } catch (error) { next(new Error(problem(error).code)); }
  });
  io.on('connection', socket => {
    presence.connect(socket.id, socket.data.guest);
    void socket.join(userChannel(socket.data.guest.guestId));
    void socket.join('session:' + socket.data.sessionId);
    const expire = () => setTimeout(() => socket.disconnect(true), Math.max(0, socket.data.expiresAt - Date.now()));
    let expiration = expire();
    const windows = new Map<string, { count: number; reset: number }>();
    let voiceActions = Promise.resolve();
    let queuedVoiceActions = 0;

    function listen<Input, Output>(event: keyof ClientEvents, schema: z.ZodType<Input>, limit: number, handle: (input: Input, guest: Guest) => Promise<Output>) {
      const listener = async (raw: unknown, ack: unknown) => {
        if (typeof ack !== 'function') return;
        const reply = ack as (response: Ack<Output>) => void;
        try {
          const now = Date.now();
          const current = windows.get(event);
          const window = current && current.reset > now ? current : { count: 0, reset: now + 10_000 };
          windows.set(event, window);
          if (++window.count > limit) throw new AppError(429, 'RATE_LIMIT', 'Slow down and try again.');
          const input = schema.parse(raw);
          const { guest } = await authenticate(socket.data.token);
          if (!socket.connected) return;
          reply({ ok: true, data: await handle(input, guest) });
        } catch (error) {
          const failure = problem(error);
          if (failure.status >= 500) log.warn({ event, code: failure.code }, 'Socket action failed');
          reply({ ok: false, error: { code: failure.code, message: failure.message } });
        }
      };
      socket.on(event, (raw: unknown, ack: unknown) => {
        if (typeof ack !== 'function') return;
        if (event.startsWith('webrtc:') || event.startsWith('screen:') || event.startsWith('match:') || event === 'room:leave') {
          if (queuedVoiceActions >= 96) {
            ack({ ok: false, error: { code: 'RATE_LIMIT', message: 'Too many pending voice actions.' } });
            return;
          }
          queuedVoiceActions++;
          voiceActions = voiceActions.then(() => listener(raw, ack)).finally(() => { queuedVoiceActions--; });
        } else void listener(raw, ack);
      });
    }

    listen('session:renew', z.object({ token: z.string().min(1).max(2048) }).strict(), 5, async ({ token }, guest) => {
      const renewed = await authenticate(token);
      if (renewed.sessionId !== socket.data.sessionId || renewed.guest.guestId !== guest.guestId) {
        throw new AppError(403, 'SESSION_MISMATCH', 'This token belongs to a different session.');
      }
      if (socket.connected && renewed.expiresAt > socket.data.expiresAt) {
        socket.data.token = token;
        socket.data.expiresAt = renewed.expiresAt;
        clearTimeout(expiration);
        expiration = expire();
      }
      return null;
    });

    listen('room:join', roomInput, 15, ({ roomId }, guest) => retention.run(roomId, async () => {
      const room = await requireMembership(roomId, guest.guestId);
      if (!socket.connected) throw forbidden();
      if (room.kind === 'custom') seat(roomId, guest.guestId, room.capacity ?? 4);
      if (!presence.participants(roomId).length) await retention.reconcile(roomId, true);
      if (!socket.connected) {
        void retention.left(roomId);
        throw forbidden();
      }
      await socket.join(channel(roomId));
      reservations.get(roomId)?.delete(guest.guestId);
      if (presence.join(socket.id, roomId)) {
        io.to(channel(roomId)).emit('room:user-joined', { roomId, guest });
        broadcast(roomId);
      } else socket.emit('room:participants', roomRoster(roomId));
      return presence.participants(roomId);
    }));
    listen('room:leave', roomInput, 15, async ({ roomId }, guest) => {
      if (presence.has(socket.id, roomId)) {
        matching.cancel(guest.guestId, socket.id);
        voice.leaveRoom(socket.id, roomId);
      }
      await socket.leave(channel(roomId));
      if (presence.leave(socket.id, roomId)) await departed(roomId, guest);
      return null;
    });
    const permit = async (roomId: string, guest: Guest) => {
      const [room] = await Promise.all([requireMembership(roomId, guest.guestId), requireVoiceAccess(roomId, guest.guestId)]);
      if (!socket.connected || !presence.has(socket.id, roomId)) throw forbidden();
      return room;
    };
    listen('webrtc:join', voiceJoin, 8, async ({ roomId, directConsent, matchId, screenCapable }, guest) => {
      requireVoice(directConsent);
      const room = await permit(roomId, guest);
      if (room.kind === 'group' || room.kind === 'direct' && !matchId) throw forbidden();
      const denied = await currentBlocks(guest.guestId);
      if (!socket.connected || !presence.has(socket.id, roomId)) throw forbidden();
      if (matching.activeId(guest.guestId) && !matchId) {
        throw new AppError(409, 'MATCH_IN_USE', 'End your private match before joining public voice.');
      }
      if (matchId) matching.authorize({ socketId: socket.id, guest, roomId }, matchId, denied);
      return voice.join(socket.id, roomId, guest, id => denied.has(id), matchId, screenCapable);
    });
    listen('webrtc:ready', voiceMember, 8, async ({ peerId }, guest) => {
      const { roomId } = voice.own(socket.id, peerId);
      await permit(roomId, guest);
      const snapshot = voice.ready(socket.id, peerId);
      if (snapshot.matchId) matching.joined(guest.guestId, snapshot.matchId, snapshot.peers.length);
      return snapshot;
    });
    listen('webrtc:leave', voiceMember, 12, async ({ peerId }, guest) => {
      const member = voice.own(socket.id, peerId);
      if (member.matchId) matching.cancel(guest.guestId, socket.id);
      voice.remove(socket.id);
      return null;
    });
    listen('webrtc:signal', voiceSignal, 180, async (input, guest) => {
      const { roomId } = voice.own(socket.id, input.peerId);
      const scoped = roomId.startsWith('r-') || roomId.startsWith('dm-');
      if (scoped) await permit(roomId, guest);
      const delivery = voice.signal(socket.id, input);
      if (delivery) {
        if (scoped) {
          const target = io.sockets.sockets.get(delivery.socketId);
          if (!target?.connected || !presence.has(target.id, roomId)) throw forbidden();
          await Promise.all([requireMembership(roomId, target.data.guest.guestId), requireVoiceAccess(roomId, target.data.guest.guestId)]);
        }
        io.to(delivery.socketId).emit('webrtc:signal', delivery.event);
      }
      return null;
    });
    listen('webrtc:mic', voiceMember.extend({ on: z.boolean() }), 14, async ({ peerId, on }) => {
      voice.update(socket.id, peerId, { microphone: on });
      return null;
    });
    listen('room:quick-reaction', quickReactionInput, 12, async (input, guest) => {
      const member = voice.own(socket.id, input.peerId);
      await permit(member.roomId, guest);
      voice.react(socket.id, input);
      return null;
    });
    listen('webrtc:hand', voiceMember.extend({ up: z.boolean() }), 10, async ({ peerId, up }) => {
      voice.update(socket.id, peerId, { hand: up });
      return null;
    });
    const permitScreen = async (peerId: string, guest: Guest) => {
      const member = voice.own(socket.id, peerId);
      await permit(member.roomId, guest);
    };
    listen('screen:request', voiceMember, 6, async ({ peerId }, guest) => {
      await permitScreen(peerId, guest);
      return voice.requestScreen(socket.id, peerId);
    });
    listen('screen:started', screenStartedInput, 10, async ({ peerId, shareId, audio }, guest) => {
      await permitScreen(peerId, guest);
      voice.startScreen(socket.id, peerId, shareId, audio);
      return null;
    });
    listen('screen:stopped', screenIdInput, 12, async ({ peerId, shareId }) => {
      voice.stopScreen(socket.id, peerId, shareId);
      return null;
    });
    listen('match:queue', voiceJoin.omit({ matchId: true }), 6, async ({ roomId, directConsent }, guest) => {
      requireVoice(directConsent);
      if (isConversation(await permit(roomId, guest))) throw forbidden();
      const denied = await currentBlocks(guest.guestId);
      if (!socket.connected || !presence.has(socket.id, roomId)) throw forbidden();
      matching.queue({ roomId, guest, socketId: socket.id }, denied);
      return null;
    });
    listen('call:offer', voiceJoin.omit({ matchId: true }), 5, async ({ roomId, directConsent }, guest) => {
      requireVoice(directConsent);
      const room = await permit(roomId, guest);
      if (room.kind !== 'direct' || room.memberIds?.length !== 2) throw forbidden();
      const other = room.memberIds.find(id => id !== guest.guestId)!;
      await requireFriend(guest.guestId, other);
      const peer = (await io.in(channel(roomId)).fetchSockets()).find(candidate => candidate.data.guest.guestId === other);
      if (!peer || !socket.connected) throw new AppError(409, 'CALL_UNAVAILABLE', 'Both friends need to open this conversation to start a call.');
      matching.offer({ roomId, guest, socketId: socket.id }, { roomId, guest: peer.data.guest, socketId: peer.id }, [guest.guestId]);
      return null;
    });
    listen('match:accept', z.object({ id: guestIdentifier, directConsent: z.boolean().optional() }).strict(), 6, async ({ id, directConsent }, guest) => {
      const roomId = matching.roomFor(guest.guestId, socket.id, id);
      if (!roomId) throw forbidden();
      if (roomId.startsWith('dm-')) {
        requireVoice(directConsent === true);
        await permit(roomId, guest);
      } else if (directConsent !== undefined) requireVoice(directConsent);
      const denied = await currentBlocks(guest.guestId);
      if (!socket.connected) throw forbidden();
      matching.accept(socket.id, guest.guestId, id, denied);
      return null;
    });
    listen('match:cancel', z.object({}).strict(), 8, async (_input, guest) => {
      matching.cancel(guest.guestId, socket.id);
      return null;
    });
    const send = (input: z.infer<typeof sendInput>, guest: Guest) => retention.run(input.roomId, async () => {
      if (!presence.has(socket.id, input.roomId)) throw forbidden();
      const { message, created } = await sendMessage(input, guest);
      if (created) {
        await publish('message:new', message);
        void notifyConversation(input.roomId, message).catch(() => log.warn('Conversation refresh notification failed'));
      }
      return message;
    });
    listen('message:send', sendInput, 12, send);
    listen('message:reply', sendInput.extend({ replyTo: sendInput.shape.replyTo.unwrap() }), 12, send);
    listen('message:reaction', reactionInput, 20, async (input, guest) => {
      if (!presence.has(socket.id, input.roomId)) throw forbidden();
      const message = await toggleReaction(input, guest.guestId);
      await publish('message:reaction', message);
      return message;
    });
    listen('chat:typing', roomInput.extend({ typing: z.boolean() }), 20, async ({ roomId, typing }, guest) => {
      if (!presence.has(socket.id, roomId)) throw forbidden();
      const room = await requireMembership(roomId, guest.guestId);
      if (room.visibility === 'private') {
        await Promise.all((await io.in(channel(roomId)).fetchSockets()).filter(peer => peer.id !== socket.id).map(async peer => {
          try { await requireMembership(roomId, peer.data.guest.guestId); } catch { return; }
          io.to(peer.id).emit('chat:typing', { roomId, guest, typing });
        }));
      } else socket.to(channel(roomId)).emit('chat:typing', { roomId, guest, typing });
      return null;
    });
    socket.on('disconnect', () => {
      clearTimeout(expiration);
      matching.cancel(socket.data.guest.guestId, socket.id);
      voice.remove(socket.id);
      presence.disconnect(socket.id).forEach(roomId => { void departed(roomId, socket.data.guest); });
    });
  });
  return {
    io, broadcast, removeMembership, leave, eject, admit, changed, updateProfile, accountUpdated, countVoice: voice.count, paired: matching.paired, retention,
    occupied: (roomId: string) => {
      const ids = new Set(presence.participants(roomId).map(person => person.guestId));
      for (const [id, until] of reservations.get(roomId) ?? []) if (until > Date.now()) ids.add(id);
      return ids.size;
    },
    closeRoom: async (roomId: string) => {
      io.to(channel(roomId)).emit('room:removed', { roomId });
      await Promise.all(presence.participants(roomId).map(person => removeMembership(roomId, person)));
    },
    restrictVoice: (roomId: string, guestId: string) => {
      matching.leaveRoom(guestId, roomId);
      voice.revoke(guestId, roomId, 'A moderator removed you from voice.');
    },
    notifySocial: (first: string, second: string, blocked: boolean, requested: boolean, accepted: boolean) => {
      if (blocked) { blockRevision++; voice.block(first, second); matching.block(first, second); }
      io.to([userChannel(first), userChannel(second)]).emit('social:updated');
      if (requested) io.to(userChannel(second)).emit('social:friend-request', { guestId: first });
      if (accepted) io.to(userChannel(second)).emit('social:friend-accepted', { guestId: first });
      if (blocked) void Junctions.find({ isActive: true, kind: { $in: ['direct', 'group'] }, memberIds: { $all: [first, second] } })
        .select('slug').lean().then(rows => Promise.all(rows.flatMap(row => presence.participants(row.slug)
          .filter(person => [first, second].includes(person.guestId)).map(person => eject(row.slug, person)))))
        .catch(() => log.warn('Conversation subscription revocation failed'));
    },
    revoke: (guestId: string) => io.in(userChannel(guestId)).disconnectSockets(true),
    revokeSession: (sessionId: string) => io.in('session:' + sessionId).disconnectSockets(true),
    message: async (message: Parameters<ServerEvents['message:new']>[0]) => {
      await publish('message:new', message);
      void notifyConversation(message.roomId, message).catch(() => {});
    },
    reaction: (message: Parameters<ServerEvents['message:reaction']>[0]) => publish('message:reaction', message),
    updated: async (message: Parameters<ServerEvents['message:updated']>[0]) => {
      await publish('message:updated', message);
      void notifyConversation(message.roomId).catch(() => {});
    },
  };
}
