import { expect, it, vi } from 'vitest';
import { registration } from '@junction/shared';
import { hashPassword, verifyPassword } from '../apps/api/src/passwords.js';
import { createRetention, generationFilter, retentionDue } from '../apps/api/src/retention.js';
import { nextReactions } from '../apps/api/src/rooms.js';
import { Junctions, Messages } from '../apps/api/src/models.js';
import { MemoryPresence } from '../apps/api/src/presence.js';

it('normalizes usernames, enforces long passwords and validates password confirmation', () => {
  const password = 'one good phrase';
  expect(registration.parse({ username: ' Shiva_01 ', password, confirm: password }).username).toBe('shiva_01');
  expect(registration.safeParse({ username: 'safe', password, confirm: 'different phrase' }).success).toBe(false);
  expect(registration.safeParse({ username: 'safe', password: 'short', confirm: 'short' }).success).toBe(false);
});

it('produces salted Argon2id hashes and rejects invalid credentials', async () => {
  const password = 'my secure passphrase';
  const first = await hashPassword(password);
  const second = await hashPassword(password);
  expect(first).toMatch(/^argon2id-v1:[a-f0-9]{32}:[a-f0-9]{64}$/);
  expect(first).not.toBe(second);
  expect(first).not.toContain(password);
  await expect(verifyPassword(password, first)).resolves.toBe(true);
  await expect(verifyPassword('wrong', first)).resolves.toBe(false);
  await expect(verifyPassword(password, undefined)).resolves.toBe(false);
});

it('replaces and removes a single guest reaction, preserving the other participants', () => {
  const a = { guestId: 'a', emoji: '❤️' };
  const b = { guestId: 'b', emoji: '👏' };
  const replacement = { guestId: 'a', emoji: '😂' };
  expect(nextReactions([], a)).toEqual([a]);
  expect(nextReactions([a, b], a)).toEqual([b]);
  expect(nextReactions([a, b], replacement)).toEqual([b, replacement]);
  expect(nextReactions([a, b, replacement], replacement)).toEqual([b]);
});

it('starts eligibility at the continuous empty-room deadline and isolates legacy chats to generation zero', () => {
  const emptyAt = new Date(1000);
  expect(retentionDue(undefined, 400_000, 300_000)).toBe(false);
  expect(retentionDue(emptyAt, 300_999, 300_000)).toBe(false);
  expect(retentionDue(emptyAt, 301_000, 300_000)).toBe(true);
  expect(generationFilter(0)).toEqual({ $or: [{ generation: 0 }, { generation: { $exists: false } }] });
  expect(generationFilter(1)).toEqual({ generation: 1 });
});

it('cancels cleanup on a quick rejoin and retries an interrupted purge against only the old generation', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  const room = { _id: 'room', chatGeneration: 0, chatEmptyAt: null as Date | null, chatPurgeThrough: -1, chatCleared: false };
  const stored = [0, 1];
  const presence = new MemoryPresence();
  const reset = vi.fn();
  const person = { guestId: 'guest', nickname: 'Guest', avatar: 'moon' as const };
  vi.spyOn(Junctions, 'findOne').mockReturnValue({ select: () => ({ lean: async () => ({ ...room }) }) } as never);
  vi.spyOn(Junctions, 'updateOne').mockImplementation((_filter, raw) => {
    const patch = raw as { $set?: Partial<typeof room>; $inc?: { chatGeneration: number }; $max?: { chatPurgeThrough: number } };
    Object.assign(room, patch.$set);
    if (patch.$inc) room.chatGeneration += patch.$inc.chatGeneration;
    if (patch.$max) room.chatPurgeThrough = Math.max(room.chatPurgeThrough, patch.$max.chatPurgeThrough);
    return Promise.resolve({ modifiedCount: 1 }) as never;
  });
  const purge = vi.spyOn(Messages, 'deleteMany').mockImplementationOnce(() => Promise.reject(Error('Interrupted')) as never)
    .mockImplementation(filter => {
      const ranges = (filter as unknown as { $or: [{ generation: { $lte: number } }] }).$or;
      const remove = ranges[0].generation.$lte;
      for (let index = stored.length - 1; index >= 0; index--) if (stored[index] <= remove) stored.splice(index, 1);
      return Promise.resolve({ deletedCount: 1 }) as never;
    });
  try {
    const first = createRetention(presence, reset);
    presence.connect('socket', person);
    await first.left('pune');
    expect(room.chatEmptyAt?.getTime()).toBe(1_000_000);
    vi.setSystemTime(1_001_000);
    await first.run('pune', async () => { await first.reconcile('pune', true); presence.join('socket', 'pune'); });
    expect(room.chatEmptyAt).toBeNull();
    expect(purge).not.toHaveBeenCalled();
    presence.leave('socket', 'pune');
    await first.left('pune');
    vi.setSystemTime(1_401_000);
    await first.reconcile('pune');
    expect(reset).toHaveBeenCalledWith('pune', 1);
    expect(room.chatPurgeThrough).toBe(0);
    const restarted = createRetention(presence, reset);
    await restarted.reconcile('pune', true);
    expect(room.chatPurgeThrough).toBe(-1);
    expect(stored).toEqual([1]);
    expect(reset).toHaveBeenCalledTimes(1);
  } finally {
    vi.restoreAllMocks();
    vi.useRealTimers();
  }
});
