import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { customRoomInput } from '@junction/shared';
import { canManageRoom, isConversation, publicJunctions, tokenHash, validateCover } from '../apps/api/src/room-access.js';
import { createMatching } from '../apps/api/src/matching.js';

const base = { name: 'Evening Chai', city: 'hyderabad', description: '', visibility: 'private', capacity: 20,
  category: 'General Talk', language: 'Telugu', theme: 'Moss' };
const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jcXcAAAAASUVORK5CYII=';

it('keeps private conversations out of public discovery and validates room visibility, title, password and capacity', () => {
  expect(publicJunctions).toMatchObject({ kind: { $nin: ['direct', 'group'] }, visibility: { $ne: 'private' } });
  expect(isConversation({ kind: 'custom' })).toBe(false);
  expect(isConversation({ kind: 'group' })).toBe(true);
  expect(customRoomInput.safeParse(base).success).toBe(true);
  expect(customRoomInput.safeParse({ ...base, name: 'One Two Three Four' }).success).toBe(false);
  expect(customRoomInput.safeParse({ ...base, capacity: 5 }).success).toBe(false);
  expect(customRoomInput.safeParse({ ...base, password: 'tooshort'.slice(0, 7) }).success).toBe(false);
  expect(customRoomInput.safeParse({ ...base, creatorId: randomUUID() }).success).toBe(false);
});

it('allows only owner or delegated moderators and validates a bounded raster cover', () => {
  const room = { creatorId: 'owner', moderatorIds: ['moderator'] };
  expect(canManageRoom(room, 'owner')).toBe(true);
  expect(canManageRoom(room, 'moderator')).toBe(true);
  expect(canManageRoom(room, 'other')).toBe(false);
  expect(tokenHash('invite')).toMatch(/^[a-f0-9]{64}$/);
  expect(validateCover(pixel)).toBe(pixel);
  expect(() => validateCover('data:image/svg+xml;base64,PHN2Zz4=')).toThrow();
  const bytes = Buffer.from(pixel.split(',')[1], 'base64');
  bytes.writeUInt32BE(4096, 16);
  expect(() => validateCover('data:image/png;base64,' + bytes.toString('base64'))).toThrow();
});

it('binds a direct call to its two sockets and requires the recipient before voice is authorized', () => {
  const states: string[] = [];
  const matching = createMatching((id, state) => { states.push(id + ':' + state.status); }, () => {});
  const roomId = 'dm-' + randomUUID();
  const caller = { roomId, guest: { guestId: randomUUID(), nickname: 'Caller', avatar: 'moon' as const }, socketId: 'caller' };
  const callee = { roomId, guest: { guestId: randomUUID(), nickname: 'Callee', avatar: 'moon' as const }, socketId: 'callee' };
  let matchId = '';
  const engine = createMatching((_id, state) => { if (state.status === 'offered') matchId = state.id; }, () => {});
  engine.offer(caller, callee, [caller.guest.guestId]);
  expect(() => engine.authorize(caller, matchId, new Set())).toThrow();
  expect(() => engine.accept('other-tab', callee.guest.guestId, matchId, new Set())).toThrow();
  engine.accept(callee.socketId, callee.guest.guestId, matchId, new Set());
  expect(() => engine.authorize(caller, matchId, new Set())).not.toThrow();
  expect(() => engine.authorize({ ...callee, roomId: 'other' }, matchId, new Set())).toThrow();
  engine.cancel(caller.guest.guestId, caller.socketId);
  matching.offer(caller, callee);
  matching.block(caller.guest.guestId, callee.guest.guestId);
  expect(states).toEqual(['caller:offered', 'callee:offered', 'caller:idle', 'callee:idle']);
});
