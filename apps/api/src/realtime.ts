import type { Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';
import { z } from 'zod';
import { guestIdentifier, roomInput, sendInput, reactionInput, voiceJoin, voiceMember, voiceSignal, type Ack, type ClientEvents, type ServerEvents, type Guest } from '@junction/shared';
import { authenticate } from './auth.js';
import { config, log, origins } from './config.js';
import { AppError, forbidden, problem } from './errors.js';
import { type PresenceService } from './presence.js';
import { requireMembership, sendMessage, toggleReaction } from './rooms.js';
import { createVoice } from './voice.js';
import { createMatching } from './matching.js';
import { requireVoice } from './ice.js';
import { blockedGuests } from './social.js';
import { requireVoiceAccess } from './moderation.js';

export const channel = (roomId: string) => 'room:' + roomId;
const userChannel = (id: string) => 'guest:' + id;
type SocketData = { guest: Guest; expiresAt: number };

export function realtime(server: HttpServer, presence: PresenceService) {
  const io = new Server<ClientEvents, ServerEvents, Record<string, never>, SocketData>(server, {
    cors: { origin: [...origins], credentials: true },
    allowRequest: (req, done) => done(null, !req.headers.origin || origins.has(req.headers.origin)),
    maxHttpBufferSize: 8192,
  });
  const voice = createVoice({
    peers: config.WEBRTC_MAX_PEERS_PER_ROOM, spaces: config.WEBRTC_MAX_SPACES_PER_JUNCTION,
    total: config.WEBRTC_MAX_PARTICIPANTS, timeoutMs: config.WEBRTC_CONNECTION_TIMEOUT_MS,
  }, {
    snapshot: (id, state) => io.to(id).emit('webrtc:peers', state),
    revoked: (id, state) => io.to(id).emit('webrtc:revoked', state),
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
  const broadcast = (roomId: string) => io.to(channel(roomId)).emit('room:participants', { roomId, participants: presence.participants(roomId) });
  const departed = (roomId: string, guest: Guest) => {
    io.to(channel(roomId)).emit('room:user-left', { roomId, guest });
    broadcast(roomId);
  };
  const updateProfile = (guest: Guest) => {
    voice.profile(guest);
    presence.update(guest).forEach(broadcast);
  };
  const removeMembership = async (roomId: string, guest: Guest) => {
    matching.leaveRoom(guest.guestId, roomId);
    voice.revoke(guest.guestId, roomId, 'You left this Junction.');
    const sockets = await io.in(userChannel(guest.guestId)).fetchSockets();
    let changed = false;
    for (const socket of sockets) {
      await socket.leave(channel(roomId));
      changed = presence.leave(socket.id, roomId) || changed;
    }
    if (changed) departed(roomId, guest);
  };
  io.use(async (socket, next) => {
    try {
      const { guest, expiresAt } = await authenticate(socket.handshake.auth.token);
      socket.data = { guest, expiresAt };
      next();
    } catch (error) { next(new Error(problem(error).code)); }
  });
  io.on('connection', socket => {
    presence.connect(socket.id, socket.data.guest);
    void socket.join(userChannel(socket.data.guest.guestId));
    const expiration = setTimeout(() => socket.disconnect(true), Math.max(0, socket.data.expiresAt - Date.now()));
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
          const { guest } = await authenticate(socket.handshake.auth.token);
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
        if (event.startsWith('webrtc:') || event.startsWith('match:') || event === 'room:leave') {
          if (queuedVoiceActions >= 96) {
            ack({ ok: false, error: { code: 'RATE_LIMIT', message: 'Too many pending voice actions.' } });
            return;
          }
          queuedVoiceActions++;
          voiceActions = voiceActions.then(() => listener(raw, ack)).finally(() => { queuedVoiceActions--; });
        } else void listener(raw, ack);
      });
    }

    listen('room:join', roomInput, 15, async ({ roomId }, guest) => {
      await requireMembership(roomId, guest.guestId);
      if (!socket.connected) throw forbidden();
      await socket.join(channel(roomId));
      if (presence.join(socket.id, roomId)) {
        io.to(channel(roomId)).emit('room:user-joined', { roomId, guest });
        broadcast(roomId);
      }
      return presence.participants(roomId);
    });
    listen('room:leave', roomInput, 15, async ({ roomId }, guest) => {
      if (presence.has(socket.id, roomId)) {
        matching.cancel(guest.guestId, socket.id);
        voice.leaveRoom(socket.id, roomId);
      }
      await socket.leave(channel(roomId));
      if (presence.leave(socket.id, roomId)) departed(roomId, guest);
      return null;
    });
    const permit = async (roomId: string, guest: Guest) => {
      await Promise.all([requireMembership(roomId, guest.guestId), requireVoiceAccess(roomId, guest.guestId)]);
      if (!socket.connected || !presence.has(socket.id, roomId)) throw forbidden();
    };
    listen('webrtc:join', voiceJoin, 8, async ({ roomId, directConsent, matchId }, guest) => {
      requireVoice(directConsent);
      await permit(roomId, guest);
      const denied = await currentBlocks(guest.guestId);
      if (!socket.connected || !presence.has(socket.id, roomId)) throw forbidden();
      if (matching.activeId(guest.guestId) && !matchId) {
        throw new AppError(409, 'MATCH_IN_USE', 'End your private match before joining public voice.');
      }
      if (matchId) matching.authorize({ socketId: socket.id, guest, roomId }, matchId, denied);
      return voice.join(socket.id, roomId, guest, id => denied.has(id), matchId);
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
    listen('webrtc:signal', voiceSignal, 180, async input => {
      const { signal } = input;
      if (signal.type !== 'candidate') {
        const media = signal.sdp.split(/\r?\n/).filter(line => line.startsWith('m='));
        if (media.length !== 1 || !/^m=audio \d+ UDP\/TLS\/RTP\/SAVPF /.test(media[0])) throw forbidden();
      }
      const delivery = voice.signal(socket.id, input);
      if (delivery) io.to(delivery.socketId).emit('webrtc:signal', delivery.event);
      return null;
    });
    listen('webrtc:mic', voiceMember.extend({ on: z.boolean() }), 14, async ({ peerId, on }) => {
      voice.update(socket.id, peerId, { microphone: on });
      return null;
    });
    listen('webrtc:hand', voiceMember.extend({ up: z.boolean() }), 10, async ({ peerId, up }) => {
      voice.update(socket.id, peerId, { hand: up });
      return null;
    });
    listen('match:queue', voiceJoin.omit({ matchId: true }), 6, async ({ roomId, directConsent }, guest) => {
      requireVoice(directConsent);
      await permit(roomId, guest);
      const denied = await currentBlocks(guest.guestId);
      if (!socket.connected || !presence.has(socket.id, roomId)) throw forbidden();
      matching.queue({ roomId, guest, socketId: socket.id }, denied);
      return null;
    });
    listen('match:accept', z.object({ id: guestIdentifier }).strict(), 6, async ({ id }, guest) => {
      const denied = await currentBlocks(guest.guestId);
      if (!socket.connected) throw forbidden();
      matching.accept(socket.id, guest.guestId, id, denied);
      return null;
    });
    listen('match:cancel', z.object({}).strict(), 8, async (_input, guest) => {
      matching.cancel(guest.guestId, socket.id);
      return null;
    });
    const send = async (input: z.infer<typeof sendInput>, guest: Guest) => {
      if (!presence.has(socket.id, input.roomId)) throw forbidden();
      const { message, created } = await sendMessage(input, guest);
      if (created) io.to(channel(input.roomId)).emit('message:new', message);
      return message;
    };
    listen('message:send', sendInput, 12, send);
    listen('message:reply', sendInput.extend({ replyTo: sendInput.shape.replyTo.unwrap() }), 12, send);
    listen('message:reaction', reactionInput, 20, async (input, guest) => {
      if (!presence.has(socket.id, input.roomId)) throw forbidden();
      const message = await toggleReaction(input, guest.guestId);
      io.to(channel(input.roomId)).emit('message:reaction', message);
      return message;
    });
    listen('chat:typing', roomInput.extend({ typing: z.boolean() }), 20, async ({ roomId, typing }, guest) => {
      if (!presence.has(socket.id, roomId)) throw forbidden();
      await requireMembership(roomId, guest.guestId);
      socket.to(channel(roomId)).emit('chat:typing', { roomId, guest, typing });
      return null;
    });
    socket.on('disconnect', () => {
      clearTimeout(expiration);
      matching.cancel(socket.data.guest.guestId, socket.id);
      voice.remove(socket.id);
      presence.disconnect(socket.id).forEach(roomId => departed(roomId, socket.data.guest));
    });
  });
  return {
    io, broadcast, removeMembership, updateProfile, countVoice: voice.count, paired: matching.paired,
    restrictVoice: (roomId: string, guestId: string) => {
      matching.leaveRoom(guestId, roomId);
      voice.revoke(guestId, roomId, 'A moderator removed you from voice.');
    },
    notifySocial: (first: string, second: string, blocked: boolean) => {
      if (blocked) { blockRevision++; voice.block(first, second); matching.block(first, second); }
      io.to([userChannel(first), userChannel(second)]).emit('social:updated');
    },
    revoke: (guestId: string) => io.in(userChannel(guestId)).disconnectSockets(true),
    message: (message: Parameters<ServerEvents['message:new']>[0]) => io.to(channel(message.roomId)).emit('message:new', message),
    reaction: (message: Parameters<ServerEvents['message:reaction']>[0]) => io.to(channel(message.roomId)).emit('message:reaction', message),
  };
}
