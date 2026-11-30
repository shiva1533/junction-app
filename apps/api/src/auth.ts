import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import jwt from 'jsonwebtoken';
import type { Request, Response } from 'express';
import { appearanceSettings, avatars, defaultAppearance, defaultNotifications, notificationSettings, profile, socialProfile, registration, usernameInput, passwordInput,
  profileCovers, roomThemes, type Guest, type OwnProfile, type Session } from '@junction/shared';
import { z } from 'zod';
import { config, log, production } from './config.js';
import { AppError, unauthorized } from './errors.js';
import { Friendships, Guests, Sessions } from './models.js';
import { hashPassword, verifyPassword } from './passwords.js';

const accessSeconds = 2 * 60 * 60;
const sessionMs = 7 * 24 * 60 * 60 * 1000;
const refreshRaceMs = 3000;
const cookie = production ? '__Host-junction_refresh' : 'junction_refresh';
const cookieOptions = { httpOnly: true, secure: production, sameSite: production ? 'none' : 'lax', path: '/' } as const;
const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const opaque = () => randomBytes(32).toString('base64url');
export const livingIdentity = (now = new Date()) => ({ $or: [{ username: { $type: 'string' as const } }, { expiresAt: { $gt: now } }] });
export const livingRelationship = (now = new Date()) => ({ $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }] });
export const guestId = () => randomUUID();
export const unexpired = (end: Date) => end.getTime() > Date.now();

export function publicGuest(value: { guestId: string; nickname: string; avatar: string; photo?: string | null; settingsVersion?: number | null }): Guest {
  return { guestId: value.guestId, nickname: value.nickname, avatar: profile.shape.avatar.parse(value.avatar),
    photo: value.photo ?? undefined, settingsVersion: value.settingsVersion ?? undefined };
}

export function publicCard(value: { profileTheme?: string | null; coverPreset?: string | null; coverPhoto?: string | null }) {
  return { profileTheme: z.enum(roomThemes).safeParse(value.profileTheme).data,
    coverPreset: z.enum(profileCovers).safeParse(value.coverPreset).data, coverPhoto: value.coverPhoto ?? undefined };
}

export function ownGuest(value: Parameters<typeof publicGuest>[0] & Parameters<typeof publicCard>[0] & {
  username?: string | null; usernameChangedAt?: Date | null; recentRooms?: string[]; appearance?: unknown; notifications?: unknown;
}): OwnProfile {
  const settings = socialProfile.partial().parse(value);
  return { ...publicGuest(value), ...publicCard(value), ...settings, username: value.username ?? undefined,
    usernameChangedAt: value.usernameChangedAt?.toISOString(), recentRooms: value.recentRooms ?? [],
    appearance: appearanceSettings.safeParse({ ...defaultAppearance, ...appearanceSettings.partial().safeParse(value.appearance).data }).data,
    notifications: notificationSettings.safeParse({ ...defaultNotifications, ...notificationSettings.partial().safeParse(value.notifications).data }).data };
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
    Sessions.findOne({ sessionId: claims.sid, guestId: claims.sub, revokedAt: null, expiresAt: { $gt: new Date() } }).select('credentialVersion').lean(),
    Guests.findOne({ guestId: claims.sub, sessionStatus: 'active', ...livingIdentity() }).lean(),
  ]);
  if (!session || !guest || (session.credentialVersion ?? 0) !== (guest.credentialVersion ?? 0)) throw unauthorized();
  return { guest: publicGuest(guest), ownProfile: ownGuest(guest), sessionId: claims.sid, expiresAt: (claims.exp ?? 0) * 1000,
    credentialVersion: guest.credentialVersion ?? 0 };
}

export const authRequest = (req: Request) => authenticate(req.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1]);

async function startSession(res: Response, guest: Parameters<typeof ownGuest>[0] &
  { expiresAt?: Date | null; credentialVersion?: number | null }) {
  const now = new Date();
  const expiresAt = guest.expiresAt ?? new Date(now.getTime() + sessionMs);
  const sessionId = randomUUID();
  const refresh = opaque();
  await Sessions.create({ guestId: guest.guestId, sessionId, tokenFamilyId: randomUUID(),
    refreshTokenHash: hash(refresh), expiresAt, lastUsedAt: now, credentialVersion: guest.credentialVersion ?? 0 });
  res.cookie(cookie, sessionId + '.' + refresh, { ...cookieOptions, expires: expiresAt });
  return issue(ownGuest(guest), sessionId);
}

export async function createGuest(req: Request, res: Response) {
  if (req.cookies[cookie]) throw new AppError(409, 'SESSION_EXISTS', 'Recover or reset the existing guest session first.');
  const customization = profile.partial().parse(req.body);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + sessionMs);
  const guest = await Guests.create({
    guestId: guestId(), nickname: customization.nickname ?? 'Guest ' + randomInt(1000, 100000),
    avatar: customization.avatar ?? avatars[randomInt(avatars.length)], expiresAt, lastActiveAt: now,
  });
  try {
    return await startSession(res, { ...guest.toObject(), username: undefined });
  } catch (error) {
    await Guests.deleteOne({ guestId: guest.guestId }).catch(() => {});
    throw error;
  }
}

export async function rotate(req: Request, res: Response) {
  const clear = () => {
    res.clearCookie(cookie, cookieOptions);
    throw unauthorized();
  };
  let previous: ReturnType<typeof readCookie>;
  try { previous = readCookie(req); } catch { return clear(); }
  const now = new Date();
  const active = { sessionId: previous.sessionId, revokedAt: null, expiresAt: { $gt: now } };
  async function handleMismatch() {
    if (await Sessions.exists({ ...active, previousRefreshTokenHash: previous.refreshTokenHash,
      lastUsedAt: { $gt: new Date(Date.now() - refreshRaceMs) } })) {
      throw new AppError(409, 'REFRESH_CHANGED', 'Another request refreshed this session. Please retry.');
    }
    return clear();
  }
  const match = { ...active, refreshTokenHash: previous.refreshTokenHash };
  const session = await Sessions.findOne(match).lean();
  if (!session) return handleMismatch();
  const guest = await Guests.findOneAndUpdate(
    { guestId: session.guestId, sessionStatus: 'active', ...livingIdentity(now) },
    { $set: { lastActiveAt: now } },
  ).lean();
  if (!guest || (guest.credentialVersion ?? 0) !== (session.credentialVersion ?? 0)) {
    return clear();
  }
  const result = issue(ownGuest(guest), session.sessionId);
  const refresh = opaque();
  const rotationTime = new Date();
  const rotated = await Sessions.updateOne({ ...match, expiresAt: { $gt: rotationTime } }, { $set: {
    refreshTokenHash: hash(refresh), previousRefreshTokenHash: previous.refreshTokenHash, lastUsedAt: rotationTime,
  } });
  if (!rotated.modifiedCount) return handleMismatch();
  res.cookie(cookie, session.sessionId + '.' + refresh, { ...cookieOptions, expires: session.expiresAt });
  return result;
}

export async function revoke(req: Request, res: Response) {
  const credential = readCookie(req);
  const session = await Sessions.findOneAndUpdate({ ...credential, revokedAt: null }, { $set: { revokedAt: new Date() } });
  if (!session) throw unauthorized();
  await Guests.updateOne({ guestId: session.guestId, username: { $exists: false } }, { $set: { sessionStatus: 'revoked' } });
  res.clearCookie(cookie, cookieOptions);
  return session.sessionId;
}

const rejected = () => new AppError(401, 'CREDENTIALS_INVALID', 'The credentials could not be verified.');
const duplicate = (error: unknown) => typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
const loginInput = z.object({ username: usernameInput, password: z.string().min(1).max(128) }).strict();

async function retireBrowserSession(req: Request) {
  let previous;
  try { previous = readCookie(req); } catch { return; }
  const result = await Sessions.updateOne({ ...previous, revokedAt: null }, { $set: { revokedAt: new Date() } });
  return result.modifiedCount ? previous.sessionId : undefined;
}

export async function extendAccountRelationships(guestId: string) {
  const now = new Date();
  const rows = await Friendships.find({ $and: [{ $or: [{ requesterId: guestId }, { recipientId: guestId }] }, livingRelationship(now)] }).lean();
  const peers = await Guests.find({ guestId: { $in: rows.map(row => row.requesterId === guestId ? row.recipientId : row.requesterId) },
    sessionStatus: 'active', ...livingIdentity(now) }).select('guestId expiresAt').lean();
  const expiries = new Map(peers.map(peer => [peer.guestId, peer.expiresAt ?? null]));
  if (rows.length) await Friendships.bulkWrite(rows.flatMap(row => {
    const id = row.requesterId === guestId ? row.recipientId : row.requesterId;
    return expiries.has(id) ? [{ updateOne: { filter: { _id: row._id },
      update: { $set: { expiresAt: expiries.get(id) ?? null } } } }] : [];
  }));
}

export async function register(req: Request, res: Response) {
  const { username, password } = registration.parse(req.body);
  const current = req.get('authorization') ? await authRequest(req) : undefined;
  if (current?.ownProfile.username) throw new AppError(409, 'ACCOUNT_EXISTS', 'This identity already has an account.');
  if (current) {
    const session = readCookie(req);
    if (session.sessionId !== current.sessionId || !await Sessions.exists({ ...session, revokedAt: null, expiresAt: { $gt: new Date() } })) throw unauthorized();
  }
  const recoveryCode = opaque();
  const passwordHash = await hashPassword(password);
  const credentials = { username, passwordHash, recoveryHash: hash(recoveryCode) };
  const now = new Date();
  try {
    const guest = current ? await Guests.findOneAndUpdate(
      { guestId: current.guest.guestId, username: { $exists: false }, sessionStatus: 'active', expiresAt: { $gt: now } },
      { $set: credentials, $unset: { expiresAt: 1 }, $inc: { credentialVersion: 1 } }, { returnDocument: 'after' },
    ).lean() : (await Guests.create({ ...credentials, guestId: guestId(), nickname: username, avatar: 'comet', lastActiveAt: now })).toObject();
    if (!guest) throw unauthorized();
    await extendAccountRelationships(guest.guestId).catch(() => logRelationshipRetry());
    const previous = await retireBrowserSession(req);
    return { session: { ...await startSession(res, guest), recoveryCode }, previous };
  } catch (error) {
    if (duplicate(error)) throw new AppError(409, 'REGISTRATION_UNAVAILABLE', 'Could not create an account with those details.');
    throw error;
  }
}

function logRelationshipRetry() { log.warn('Account relationship expiry update will be retried on next login'); }

export async function login(req: Request, res: Response) {
  const { username, password } = loginInput.parse(req.body);
  const guest = await Guests.findOne({ username, sessionStatus: 'active' }).select('+passwordHash').lean();
  if (!await verifyPassword(password, guest?.passwordHash) || !guest) throw rejected();
  const previous = await retireBrowserSession(req);
  await extendAccountRelationships(guest.guestId).catch(() => logRelationshipRetry());
  return { session: await startSession(res, guest), previous };
}

export async function updatePassword(req: Request, res: Response, recovery = false) {
  const credential = recovery
    ? z.object({ username: usernameInput, recoveryCode: z.string().regex(/^[A-Za-z0-9_-]{43}$/), password: passwordInput }).strict().parse(req.body)
    : z.object({ currentPassword: z.string().min(1).max(128), password: passwordInput }).strict().parse(req.body);
  const match = 'username' in credential ? { username: credential.username } : { guestId: (await authRequest(req)).guest.guestId };
  const guest = await Guests.findOne({ ...match, username: (match as { username?: string }).username ?? { $type: 'string' },
    sessionStatus: 'active' }).select('+passwordHash +recoveryHash').lean();
  const valid = 'recoveryCode' in credential
    ? timingSafeEqual(Buffer.from(/^[a-f0-9]{64}$/.test(guest?.recoveryHash ?? '') ? guest!.recoveryHash! : '0'.repeat(64), 'hex'),
      Buffer.from(hash(credential.recoveryCode), 'hex')) && !!guest?.recoveryHash
    : await verifyPassword(credential.currentPassword, guest?.passwordHash);
  if (!valid || !guest) throw rejected();
  const recoveryCode = opaque();
  const passwordHash = await hashPassword(credential.password);
  const updated = await Guests.findOneAndUpdate({ _id: guest._id, credentialVersion: guest.credentialVersion ?? 0 },
    { $set: { passwordHash, recoveryHash: hash(recoveryCode) }, $inc: { credentialVersion: 1 } }, { returnDocument: 'after' }).lean();
  if (!updated) throw rejected();
  const previous = await retireBrowserSession(req);
  return { session: { ...await startSession(res, updated), recoveryCode }, guestId: updated.guestId, previous };
}
