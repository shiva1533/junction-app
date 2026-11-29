import { randomUUID } from 'node:crypto';
import type { Guest, MatchState } from '@junction/shared';
import { AppError, forbidden } from './errors.js';

type Player = { socketId: string; guest: Guest; roomId: string };
type Match = { id: string; players: [Player, Player]; accepted: Set<string>; expiresAt: number; timer?: ReturnType<typeof setTimeout> };

export function createMatching(send: (socketId: string, state: MatchState) => void, endVoice: (socketId: string, matchId: string) => void) {
  const waiting = new Map<string, Player & { timer: ReturnType<typeof setTimeout> }>();
  const matches = new Map<string, Match>();
  function cancel(guestId: string, socketId?: string) {
    const queued = waiting.get(guestId);
    if (queued && (!socketId || queued.socketId === socketId)) {
      clearTimeout(queued.timer);
      waiting.delete(guestId);
      send(queued.socketId, { status: 'idle' });
    }
    const match = matches.get(guestId);
    if (!match || (socketId && !match.players.some(p => p.socketId === socketId))) return;
    clearTimeout(match.timer);
    for (const player of match.players) {
      matches.delete(player.guest.guestId);
      endVoice(player.socketId, match.id);
      send(player.socketId, { status: 'idle' });
    }
  }
  function update(match: Match) {
    for (const [index, player] of match.players.entries()) send(player.socketId, {
      status: match.accepted.size === 2 ? 'active' : 'offered',
      id: match.id, guest: match.players[1 - index].guest, expiresAt: match.expiresAt,
      ...(player.roomId.startsWith('dm-') ? { accepted: match.accepted.has(player.guest.guestId) } : {}),
    });
  }
  function offer(first: Player, second: Player, accepted: string[] = []) {
    if (first.guest.guestId === second.guest.guestId || [first, second].some(p => matches.has(p.guest.guestId) || waiting.has(p.guest.guestId))) {
      throw new AppError(409, 'MATCH_IN_USE', 'A voice session is already open.');
    }
    const match: Match = { players: [first, second], id: randomUUID(), accepted: new Set(accepted), expiresAt: Date.now() + 30_000 };
    match.timer = setTimeout(() => cancel(first.guest.guestId, first.socketId), 30_000);
    match.timer.unref();
    for (const member of match.players) matches.set(member.guest.guestId, match);
    update(match);
  }
  return {
    cancel, offer,
    leaveRoom(guestId: string, roomId: string) {
      const participant = matches.get(guestId)?.players.find(player => player.guest.guestId === guestId) ?? waiting.get(guestId);
      if (participant?.roomId === roomId) cancel(guestId);
    },
    paired(first: string, second: string) {
      const match = matches.get(first);
      return !!match && match.accepted.size === 2 && match === matches.get(second);
    },
    activeId(guestId: string) {
      const match = matches.get(guestId);
      return match?.accepted.size === 2 ? match.id : undefined;
    },
    roomFor(guestId: string, socketId: string, matchId: string) {
      const match = matches.get(guestId);
      return match?.id === matchId ? match.players.find(player => player.socketId === socketId)?.roomId : undefined;
    },
    queue(player: Player, blocked: ReadonlySet<string>) {
      const guestId = player.guest.guestId;
      if (matches.has(guestId) || waiting.has(guestId)) throw new AppError(409, 'MATCH_IN_USE', 'A matching session is already open.');
      // Only guests who have opted in and are currently waiting can be selected.
      const peer = [...waiting.values()].find(other => !blocked.has(other.guest.guestId));
      if (!peer) {
        const timer = setTimeout(() => cancel(guestId, player.socketId), 60_000);
        timer.unref();
        waiting.set(guestId, { ...player, timer });
        send(player.socketId, { status: 'waiting' });
        return;
      }
      clearTimeout(peer.timer);
      waiting.delete(peer.guest.guestId);
      offer(peer, player);
    },
    accept(socketId: string, guestId: string, id: string, blocked: ReadonlySet<string>) {
      const match = matches.get(guestId);
      if (!match || match.id !== id || !match.players.some(p => p.socketId === socketId)) throw forbidden();
      if (match.players.some(p => blocked.has(p.guest.guestId))) {
        cancel(guestId);
        throw forbidden();
      }
      if (match.accepted.size === 2) return;
      if (match.expiresAt <= Date.now()) throw forbidden();
      match.accepted.add(guestId);
      if (match.accepted.size === 2) {
        clearTimeout(match.timer);
        match.expiresAt = Date.now() + 30_000;
        match.timer = setTimeout(() => cancel(guestId), 30_000);
        match.timer.unref();
        update(match);
      }
    },
    authorize(player: Player, id: string, blocked: ReadonlySet<string>) {
      const match = matches.get(player.guest.guestId);
      if (!match || match.id !== id || match.accepted.size !== 2 ||
          !match.players.some(p => p.socketId === player.socketId && p.roomId === player.roomId) ||
          match.players.some(p => blocked.has(p.guest.guestId))) throw forbidden();
    },
    joined(guestId: string, id: string, members: number) {
      const match = matches.get(guestId);
      if (match?.id === id && members === 2) clearTimeout(match.timer);
    },
    block(first: string, second: string) {
      if (matches.has(first) && matches.get(first) === matches.get(second)) cancel(first);
    },
  };
}
