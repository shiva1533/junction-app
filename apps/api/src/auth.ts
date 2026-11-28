import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import type { Request, Response } from 'express';
import { avatars, profile, socialProfile, type Guest, type OwnProfile, type Session } from '@junction/shared';
import { config, production } from './config.js';
import { AppError, unauthorized } from './errors.js';
import { Guests, Sessions } from './models.js';

const accessSeconds = 600;
const sessionMs = 7 * 24 * 60 * 60 * 1000;
const cookie = production ? '__Host-junction_refresh' : 'junction_refresh';
const cookieOptions = { httpOnly: true, secure: production, sameSite: production ? 'none' : 'lax', path: '/' } as const;
const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const opaque = () => randomBytes(32).toString('base64url');
export const guestId = () => randomUUID();
export const unexpired = (end: Date) => end.getTime() > Date.now();

export function publicGuest(value: { guestId: string; nickname: string; avatar: string }): Guest {
  return { guestId: value.guestId, ...profile.parse(value) };
}

export function ownGuest(value: Parameters<typeof publicGuest>[0] & Partial<OwnProfile>): OwnProfile {
  const settings = socialProfile.partial().parse(value);
  return { ...publicGuest(value), ...settings };
}

export function issue(guest: OwnProfile, sessionId: string): Session {
  const now = Math.floor(Date.now() / 1000);
  return {
    guest, expiresAt: (now + accessSeconds) * 1000,
    accessToken: jwt.sign({ sid: sessionId, iat: now }, config.JWT_SECRET, {
      algorithm: 'HS256', subject: guest.guestId, issuer: 'junction', audience: 'junction-web', expiresIn: accessSeconds,
    }),
  };
}

function readCookie(req: Request) {
  const raw: unknown = req.cookies[cookie];
  if (typeof raw !== 'string' || !/^[a-f0-9-]{36}\.[A-Za-z0-9_-]{43}$/.test(raw)) throw unauthorized();
  const [sessionId, secret] = raw.split('.');
  return { sessionId, refreshTokenHash: hash(secret) };
}

export async function authenticate(token: unknown) {
  if (typeof token !== 'string') throw unauthorized();
  let claims;
  try {
    claims = jwt.verify(token, config.JWT_SECRET, { algorithms: ['HS256'], issuer: 'junction', audience: 'junction-web' });
  } catch { throw unauthorized(); }
  if (typeof claims === 'string' || typeof claims.sub !== 'string' || typeof claims.sid !== 'string') throw unauthorized();
  const [session, guest] = await Promise.all([
    Sessions.exists({ sessionId: claims.sid, guestId: claims.sub, revokedAt: null, expiresAt: { $gt: new Date() } }),
    Guests.findOne({ guestId: claims.sub, sessionStatus: 'active', expiresAt: { $gt: new Date() } }).lean(),
  ]);
  if (!session || !guest) throw unauthorized();
  return { guest: publicGuest(guest), ownProfile: ownGuest(guest), sessionId: claims.sid, expiresAt: (claims.exp ?? 0) * 1000 };
}

export const authRequest = (req: Request) => authenticate(req.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1]);

export async function createGuest(req: Request, res: Response) {
  if (req.cookies[cookie]) throw new AppError(409, 'SESSION_EXISTS', 'Recover or reset the existing guest session first.');
  const customization = profile.partial().parse(req.body);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + sessionMs);
  const guest = await Guests.create({
    guestId: guestId(), nickname: customization.nickname ?? 'Guest ' + randomInt(1000, 100000),
    avatar: customization.avatar ?? avatars[randomInt(avatars.length)], expiresAt, lastActiveAt: now,
  });
  const sessionId = randomUUID();
  const refresh = opaque();
  try {
    await Sessions.create({ guestId: guest.guestId, sessionId, tokenFamilyId: randomUUID(), refreshTokenHash: hash(refresh), expiresAt, lastUsedAt: now });
  } catch (error) {
    await Guests.deleteOne({ guestId: guest.guestId }).catch(() => {});
    throw error;
  }
  res.cookie(cookie, sessionId + '.' + refresh, { ...cookieOptions, expires: expiresAt });
  return issue(ownGuest(guest.toObject()), sessionId);
}

export async function rotate(req: Request, res: Response) {
  let previous;
  try { previous = readCookie(req); } catch { res.clearCookie(cookie, cookieOptions); throw unauthorized(); }
  const refresh = opaque();
  const now = new Date();
  const session = await Sessions.findOneAndUpdate(
    { ...previous, revokedAt: null, expiresAt: { $gt: now } },
    { $set: { refreshTokenHash: hash(refresh), lastUsedAt: now } },
  );
  if (!session) {
    const active = await Sessions.exists({ sessionId: previous.sessionId, revokedAt: null, expiresAt: { $gt: now } });
    if (active) throw new AppError(409, 'REFRESH_CHANGED', 'The refresh credential changed. Retry with the current browser session.');
    res.clearCookie(cookie, cookieOptions);
    throw unauthorized();
  }
  const guest = await Guests.findOneAndUpdate(
    { guestId: session.guestId, sessionStatus: 'active', expiresAt: { $gt: now } },
    { $set: { lastActiveAt: now } },
  );
  if (!guest) { res.clearCookie(cookie, cookieOptions); throw unauthorized(); }
  res.cookie(cookie, session.sessionId + '.' + refresh, { ...cookieOptions, expires: session.expiresAt });
  return issue(ownGuest(guest.toObject()), session.sessionId);
}

export async function revoke(req: Request, res: Response) {
  const credential = readCookie(req);
  const session = await Sessions.findOneAndUpdate({ ...credential, revokedAt: null }, { $set: { revokedAt: new Date() } });
  if (!session) throw unauthorized();
  await Guests.updateOne({ guestId: session.guestId }, { $set: { sessionStatus: 'revoked' } });
  res.clearCookie(cookie, cookieOptions);
  return session.guestId;
}
