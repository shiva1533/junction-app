import { createHash } from 'node:crypto';
import type { Request, Response } from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { rotate } from '../apps/api/src/auth.js';
import { Guests, Sessions } from '../apps/api/src/models.js';

const id = '07d96130-589c-4e7e-b556-55c13cc9f262';
const secret = 'z'.repeat(43);
const digest = createHash('sha256').update(secret).digest('hex');
const req = { cookies: { junction_refresh: id + '.' + secret } } as Request;
const user = { guestId: id, nickname: 'Current Guest', avatar: 'moon', credentialVersion: 0 };
const session = { sessionId: id, guestId: id, expiresAt: new Date(Date.now() + 60000), credentialVersion: 0 };
const reply = () => ({ cookie: vi.fn(), clearCookie: vi.fn() });

describe('refresh credential rotation', () => {
  afterEach(() => vi.restoreAllMocks());

  it('clears a stale cookie and issues no credentials', async () => {
    vi.spyOn(Sessions, 'findOne').mockImplementation(() => ({ lean: async () => null }) as never);
    const knownRace = vi.spyOn(Sessions, 'exists').mockResolvedValue(null);
    const res = reply();
    await expect(rotate(req, res as unknown as Response)).rejects.toMatchObject({ status: 401, code: 'SESSION_REQUIRED' });
    expect(knownRace).toHaveBeenCalledWith(expect.objectContaining({ sessionId: id, previousRefreshTokenHash: digest }));
    expect(res.clearCookie).toHaveBeenCalledWith('junction_refresh', expect.objectContaining({ path: '/', httpOnly: true }));
    expect(res.cookie).not.toHaveBeenCalled();
  });

  it('keeps a recent rotation race retryable without setting or clearing a cookie', async () => {
    vi.spyOn(Sessions, 'findOne').mockImplementation(() => ({ lean: async () => session }) as never);
    vi.spyOn(Guests, 'findOneAndUpdate').mockImplementation(() => ({ lean: async () => user }) as never);
    vi.spyOn(Sessions, 'updateOne').mockResolvedValue({ modifiedCount: 0 } as never);
    vi.spyOn(Sessions, 'exists').mockResolvedValue({ _id: id } as never);
    const res = reply();
    await expect(rotate(req, res as unknown as Response)).rejects.toMatchObject({ status: 409, code: 'REFRESH_CHANGED' });
    expect(res.clearCookie).not.toHaveBeenCalled();
    expect(res.cookie).not.toHaveBeenCalled();
  });

  it('keeps the current credential if loading its identity fails, and rotates only after it succeeds', async () => {
    vi.spyOn(Sessions, 'findOne').mockImplementation(() => ({ lean: async () => session }) as never);
    const lookup = vi.spyOn(Guests, 'findOneAndUpdate')
      .mockImplementationOnce(() => ({ lean: async () => { throw Error('database unavailable'); } }) as never)
      .mockImplementationOnce(() => ({ lean: async () => user }) as never);
    const rotateToken = vi.spyOn(Sessions, 'updateOne').mockResolvedValue({ modifiedCount: 1 } as never);
    const res = reply();
    await expect(rotate(req, res as unknown as Response)).rejects.toThrow('database unavailable');
    expect(rotateToken).not.toHaveBeenCalled();
    expect(res.clearCookie).not.toHaveBeenCalled();
    await expect(rotate(req, res as unknown as Response)).resolves.toMatchObject({ guest: { guestId: id } });
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(rotateToken).toHaveBeenCalledWith(expect.objectContaining({ refreshTokenHash: digest }), { $set: {
      previousRefreshTokenHash: digest, refreshTokenHash: expect.not.stringMatching(digest), lastUsedAt: expect.any(Date),
    } });
    expect(res.cookie).toHaveBeenCalledWith('junction_refresh', expect.stringMatching(/^07d96130-/), expect.any(Object));
  });
});
