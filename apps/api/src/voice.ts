import { randomUUID } from 'node:crypto';
import type { Guest, VoicePeer, VoiceSnapshot, QuickReaction, quickReactionInput, voiceSignal } from '@junction/shared';
import type { z } from 'zod';
import { AppError, forbidden } from './errors.js';

type Member = {
  socketId: string; roomId: string; space: number; matchId?: string; peer: VoicePeer;
  ready: boolean; reservation?: ReturnType<typeof setTimeout>; signals: Set<string>;
  screen?: { shareId: string; active: boolean; audio: boolean; timer?: ReturnType<typeof setTimeout> };
};
type Delivery = {
  snapshot: (socketId: string, state: VoiceSnapshot) => void;
  revoked: (socketId: string, state: { peerId: string; message: string }) => void;
  reaction?: (socketId: string, reaction: QuickReaction) => void;
  rosterChanged?: (roomId: string) => void;
};

export function createVoice(limits: { peers: number; spaces: number; total: number; timeoutMs: number; reactionCooldownMs?: number }, send: Delivery) {
  const sockets = new Map<string, Member>();
  const guests = new Map<string, Member>();
  const peers = new Map<string, Member>();
  const blocked = new Set<string>();
  const reactions = new Map<string, { time: number; events: Map<string, number> }>();
  const participants = (roomId: string) => [...sockets.values()]
    .filter(member => member.ready && !member.matchId && member.roomId === roomId)
    .map(member => member.peer.guestId);
  let nextReactionSweep = 0;
  const key = (a: string, b: string) => [a, b].sort().join(':');
  const sameSpace = (a: Member, b: Member) => a.matchId || b.matchId
    ? !!a.matchId && a.matchId === b.matchId
    : a.roomId === b.roomId && a.space === b.space;
  const canPair = (a: Member, b: Member) => sameSpace(a, b) &&
    !blocked.has(key(a.peer.guestId, b.peer.guestId));
  const snapshot = (member: Member): VoiceSnapshot => {
    const visible = [...sockets.values()].filter(other => other.ready && canPair(member, other));
    const sharer = member.peer.screenCapable ? visible.find(other => other.screen?.active) : undefined;
    return {
      roomId: member.roomId, space: member.space, matchId: member.matchId, ownPeerId: member.peer.peerId,
      peers: visible.map(other => ({ ...other.peer })),
      ...(sharer?.screen ? { screen: { peerId: sharer.peer.peerId, shareId: sharer.screen.shareId, audio: sharer.screen.audio } } : {}),
    };
  };
  function broadcast(member: Member) {
    for (const other of sockets.values()) if (other.ready && sameSpace(member, other)) send.snapshot(other.socketId, snapshot(other));
  }
  function remove(socketId: string, message?: string) {
    const member = sockets.get(socketId);
    if (!member) return;
    clearTimeout(member.reservation);
    clearTimeout(member.screen?.timer);
    sockets.delete(socketId);
    guests.delete(member.peer.guestId);
    peers.delete(member.peer.peerId);
    for (const other of sockets.values()) blocked.delete(key(member.peer.guestId, other.peer.guestId));
    if (message) send.revoked(socketId, { peerId: member.peer.peerId, message });
    if (member.ready) {
      broadcast(member);
      if (!member.matchId) send.rosterChanged?.(member.roomId);
    }
  }
  function own(socketId: string, peerId: string) {
    const member = sockets.get(socketId);
    if (!member || member.peer.peerId !== peerId) throw forbidden();
    return member;
  }
  function join(socketId: string, roomId: string, guest: Guest, isBlocked: (id: string) => boolean, matchId?: string, screenCapable = false) {
    const current = guests.get(guest.guestId);
    if (current?.socketId === socketId && current.roomId === roomId && current.matchId === matchId) return snapshot(current);
    if (current && current.socketId !== socketId) throw new AppError(409, 'VOICE_IN_USE', 'Voice is already open in another tab.');
    if (sockets.size - Number(!!current) >= limits.total) throw full();
    const active = [...sockets.values()].filter(other => other !== current);
    const space = matchId ? 0 : Array.from({ length: limits.spaces }, (_, i) => i + 1).find(candidate => {
      const members = active.filter(other => !other.matchId && other.roomId === roomId && other.space === candidate);
      return members.length < limits.peers && !members.some(other => isBlocked(other.peer.guestId));
    });
    if (space === undefined || (matchId && active.filter(other => other.matchId === matchId).length >= 2)) throw full();
    if (current) remove(socketId);
    for (const other of active) if (isBlocked(other.peer.guestId)) blocked.add(key(guest.guestId, other.peer.guestId));
    const member: Member = {
      socketId, roomId, space, matchId, ready: false, signals: new Set(),
      peer: { ...guest, peerId: randomUUID(), microphone: false, hand: false, ...(screenCapable ? { screenCapable } : {}) },
    };
    member.reservation = setTimeout(() => remove(socketId, 'Voice entry timed out. Retry to reconnect.'), limits.timeoutMs);
    member.reservation.unref();
    sockets.set(socketId, member);
    guests.set(guest.guestId, member);
    peers.set(member.peer.peerId, member);
    return snapshot(member);
  }
  function screenMember(socketId: string, peerId: string) {
    const member = own(socketId, peerId);
    if (!member.ready || !member.peer.screenCapable) throw forbidden();
    return member;
  }
  return {
    join, remove, own,
    react(socketId: string, input: z.infer<typeof quickReactionInput>) {
      const member = own(socketId, input.peerId);
      if (!member.ready) throw forbidden();
      const now = Date.now();
      if (now >= nextReactionSweep) {
        for (const [guestId, entry] of reactions) if (now - entry.time >= 10_000) reactions.delete(guestId);
        nextReactionSweep = now + 10_000;
      }
      const entry = reactions.get(member.peer.guestId) ?? { time: -Infinity, events: new Map<string, number>() };
      for (const [id, time] of entry.events) if (now - time >= 10_000) entry.events.delete(id);
      if (entry.events.has(input.eventId)) return;
      if (now - entry.time < (limits.reactionCooldownMs ?? 1000) || entry.events.size >= 5) {
        throw new AppError(429, 'REACTION_COOLDOWN', 'Give it a moment before reacting again.');
      }
      entry.time = now;
      entry.events.set(input.eventId, now);
      reactions.set(member.peer.guestId, entry);
      const reaction = { id: randomUUID(), peerId: member.peer.peerId, emoji: input.emoji };
      for (const other of sockets.values()) if (other.ready && canPair(member, other)) send.reaction?.(other.socketId, reaction);
    },
    endMatch(socketId: string, matchId: string) {
      if (sockets.get(socketId)?.matchId === matchId) remove(socketId);
    },
    leaveRoom(socketId: string, roomId: string) {
      if (sockets.get(socketId)?.roomId === roomId) remove(socketId);
    },
    ready(socketId: string, peerId: string) {
      const member = own(socketId, peerId);
      if (!member.ready) {
        clearTimeout(member.reservation);
        member.ready = true;
        broadcast(member);
        if (!member.matchId) send.rosterChanged?.(member.roomId);
      }
      return snapshot(member);
    },
    signal(socketId: string, input: z.infer<typeof voiceSignal>) {
      const sender = own(socketId, input.peerId);
      const target = peers.get(input.target);
      if (!sender.ready || !target?.ready || target === sender || !canPair(sender, target)) throw forbidden();
      if ((input.signal.type === 'offer' || input.signal.type === 'answer') && !validVoiceMedia(input.signal.sdp, !!sender.peer.screenCapable && !!target.peer.screenCapable)) {
        throw forbidden();
      }
      if (sender.signals.has(input.signalId)) return;
      if (sender.signals.size === 256) sender.signals.delete(sender.signals.values().next().value!);
      sender.signals.add(input.signalId);
      return { socketId: target.socketId, event: { to: target.peer.peerId, from: sender.peer.peerId, signal: input.signal } };
    },
    requestScreen(socketId: string, peerId: string) {
      const member = screenMember(socketId, peerId);
      if ([...sockets.values()].some(other => other.screen && sameSpace(member, other))) {
        throw new AppError(409, 'SCREEN_BUSY', 'A participant is already sharing or choosing a screen.');
      }
      const shareId = randomUUID();
      const timer = setTimeout(() => { if (member.screen?.shareId === shareId) member.screen = undefined; }, 90_000);
      timer.unref();
      member.screen = { shareId, active: false, audio: false, timer };
      return { shareId };
    },
    startScreen(socketId: string, peerId: string, shareId: string, audio: boolean) {
      const member = screenMember(socketId, peerId);
      const share = member.screen;
      if (!share || share.shareId !== shareId) throw new AppError(409, 'SCREEN_EXPIRED', 'Screen sharing permission expired. Try again.');
      clearTimeout(share.timer);
      share.timer = undefined;
      share.active = true;
      share.audio = audio;
      broadcast(member);
    },
    stopScreen(socketId: string, peerId: string, shareId: string) {
      const member = screenMember(socketId, peerId);
      const share = member.screen;
      if (share?.shareId !== shareId) return;
      clearTimeout(share.timer);
      member.screen = undefined;
      if (share.active) broadcast(member);
    },
    update(socketId: string, peerId: string, patch: Partial<Pick<VoicePeer, 'microphone' | 'hand'>>) {
      const member = own(socketId, peerId);
      if (!member.ready) throw forbidden();
      Object.assign(member.peer, patch);
      broadcast(member);
    },
    profile(guest: Guest) {
      const member = guests.get(guest.guestId);
      if (member) { Object.assign(member.peer, guest); broadcast(member); }
    },
    revoke(guestId: string, roomId?: string, message?: string) {
      const member = guests.get(guestId);
      if (member && (!roomId || member.roomId === roomId)) remove(member.socketId, message);
    },
    block(first: string, second: string) {
      const a = guests.get(first);
      const b = guests.get(second);
      if (!a || !b) return;
      blocked.add(key(first, second));
      if (sameSpace(a, b)) broadcast(a);
    },
    participants,
    count: (roomId: string) => participants(roomId).length,
  };
}

export function validVoiceMedia(sdp: string, screenCapable: boolean) {
  const media = sdp.split(/\r?\n/).filter(line => line.startsWith('m='));
  const kinds = media.map(line => /^m=(audio|video) \d+ UDP\/TLS\/RTP\/SAVPF [\d ]+$/.exec(line)?.[1]);
  return kinds.length === 1 && kinds[0] === 'audio' ||
    screenCapable && kinds.length === 3 && kinds[0] === 'audio' && kinds[1] === 'video' && kinds[2] === 'audio';
}

function full() { return new AppError(409, 'VOICE_FULL', 'All available voice spaces are full. Chat is still available.'); }
