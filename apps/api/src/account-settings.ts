import { randomUUID } from 'node:crypto';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { accountProfileUpdate, appearanceSettings, availableUsername, guestIdentifier, nickname, notificationSettings,
  photoKind, usernameCooldown, type AccountSettings } from '@junction/shared';
import { authRequest, livingIdentity, ownGuest, publicGuest } from './auth.js';
import { AppError, unauthorized } from './errors.js';
import { AccountFeedback, Guests, Junctions, ProfileImages, Sessions } from './models.js';
import { encodePhoto } from './profile-images.js';
import { verifyPassword } from './passwords.js';
import { publicJunctions } from './room-access.js';
import type { realtime } from './realtime.js';

const currentPassword = z.string().min(1).max(128);
const uploadLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 12, standardHeaders: 'draft-8', legacyHeaders: false,
  handler: (_req, _res, next) => next(new AppError(429, 'RATE_LIMIT', 'Too many uploads. Try again later.')) });
const preferenceFields = (group: 'appearance' | 'notifications', changes: object) =>
  Object.fromEntries(Object.entries(changes).map(([key, value]) => [group + '.' + key, value]));
const settingsFilter = (guestId: string, credentialVersion: number) => ({
  guestId, credentialVersion: credentialVersion === 0 ? { $in: [0, null] } : credentialVersion,
  sessionStatus: 'active' as const, ...livingIdentity(),
});

export function accountSettingsRouter(rt: ReturnType<typeof realtime>, sensitiveLimiter: express.RequestHandler) {
  const router = express.Router();
  type Auth = Awaited<ReturnType<typeof authRequest>>;
  const filter = (auth: Auth) => settingsFilter(auth.guest.guestId, auth.credentialVersion);
  const sessionsFor = (auth: Auth) => ({
    guestId: auth.guest.guestId, credentialVersion: filter(auth).credentialVersion, revokedAt: null, expiresAt: { $gt: new Date() },
  });
  async function requirePassword(auth: Auth, password: string) {
    if (!auth.ownProfile.username) throw new AppError(403, 'ACCOUNT_REQUIRED', 'Create an account to use this setting.');
    const guest = await Guests.findOne(filter(auth)).select('+passwordHash').lean();
    if (!await verifyPassword(password, guest?.passwordHash) || !guest) {
      throw new AppError(403, 'CREDENTIALS_INVALID', 'The current password could not be verified.');
    }
    return guest;
  }
  async function update(auth: Auth, changes: Record<string, unknown>, publicChange = false) {
    const updated = await Guests.findOneAndUpdate(filter(auth), { $set: changes, $inc: { settingsVersion: 1 } }, { returnDocument: 'after' }).lean();
    if (!updated) throw unauthorized();
    if (publicChange) rt.updateProfile(publicGuest(updated));
    else rt.accountUpdated(auth.guest.guestId);
    const oldPhotos = ['photo', 'coverPhoto'].flatMap(key => {
      const previous = auth.ownProfile[key as 'photo' | 'coverPhoto'];
      return previous && key in changes && changes[key] !== previous ? [previous] : [];
    });
    if (oldPhotos.length) void ProfileImages.deleteMany({ imageId: { $in: oldPhotos }, guestId: auth.guest.guestId })
      .catch(() => { /* The scheduled sweep removes unreferenced images. */ });
    return ownGuest(updated);
  }
  router.get('/account/settings', async (req, res) => {
    const auth = await authRequest(req);
    const active = sessionsFor(auth);
    const [current, others] = await Promise.all([
      Sessions.findOne({ ...active, sessionId: auth.sessionId }).select('sessionId expiresAt lastUsedAt').lean(),
      Sessions.find({ ...active, sessionId: { $ne: auth.sessionId } }).select('sessionId expiresAt lastUsedAt').sort({ lastUsedAt: -1 }).limit(30).lean(),
    ]);
    const result: AccountSettings = { profile: auth.ownProfile, sessions: (current ? [current, ...others] : others).map(session => ({
      current: session.sessionId === auth.sessionId, lastUsedAt: session.lastUsedAt.toISOString(), expiresAt: session.expiresAt.toISOString(),
    })) };
    res.json(result);
  });
  router.patch('/account/profile', async (req, res) => {
    const auth = await authRequest(req);
    const { useIllustration, ...input } = accountProfileUpdate.parse(req.body);
    if (input.nickname !== undefined && !auth.ownProfile.username) nickname.parse(input.nickname);
    if (input.favoriteRooms?.length && await Junctions.countDocuments({ slug: { $in: input.favoriteRooms }, isActive: true,
      ...publicJunctions }) !== input.favoriteRooms.length) {
      throw new AppError(400, 'UNKNOWN_FAVORITE', 'Choose favorite Junctions from the available rooms.');
    }
    res.json(await update(auth, { ...input, ...(useIllustration ? { photo: null } : {}),
      ...(input.coverPreset !== undefined ? { coverPhoto: null } : {}) }, true));
  });
  router.patch('/account/username', sensitiveLimiter, async (req, res) => {
    const auth = await authRequest(req);
    const input = z.object({ username: availableUsername, currentPassword }).strict().parse(req.body);
    const guest = await requirePassword(auth, input.currentPassword);
    if (guest.username === input.username) return res.json(ownGuest(guest));
    const now = new Date();
    try {
      const updated = await Guests.findOneAndUpdate({ ...filter(auth), username: guest.username,
        $and: [{ $or: [{ usernameChangedAt: null }, { usernameChangedAt: { $lte: new Date(now.getTime() - usernameCooldown) } }] }],
      }, { $set: { username: input.username, usernameChangedAt: now }, $inc: { settingsVersion: 1 } }, { returnDocument: 'after' }).lean();
      if (!updated) throw new AppError(409, 'USERNAME_COOLDOWN', 'You can change your username once every 14 days.');
      rt.updateProfile(publicGuest(updated));
      res.json(ownGuest(updated));
    } catch (error) {
      if (typeof error === 'object' && error && 'code' in error && error.code === 11000) {
        throw new AppError(409, 'USERNAME_UNAVAILABLE', 'This username is unavailable.');
      }
      throw error;
    }
  });
  router.patch('/account/appearance', async (req, res) => res.json(await update(await authRequest(req),
    preferenceFields('appearance', appearanceSettings.partial().parse(req.body)))));
  router.patch('/account/notifications', async (req, res) => res.json(await update(await authRequest(req),
    preferenceFields('notifications', notificationSettings.partial().parse(req.body)))));
  router.post('/account/sessions/revoke', sensitiveLimiter, async (req, res) => {
    const auth = await authRequest(req);
    const input = z.object({ currentPassword }).strict().parse(req.body);
    await requirePassword(auth, input.currentPassword);
    const query = { ...sessionsFor(auth), sessionId: { $ne: auth.sessionId } };
    const others = await Sessions.find(query).select('sessionId').lean();
    const ids = others.map(session => session.sessionId);
    if (ids.length) {
      await Sessions.updateMany({ ...query, sessionId: { $in: ids } }, { $set: { revokedAt: new Date() } });
      ids.forEach(rt.revokeSession);
    }
    rt.accountUpdated(auth.guest.guestId);
    res.json(null);
  });
  router.post('/account/feedback', sensitiveLimiter, async (req, res) => {
    const { guest } = await authRequest(req);
    const { content } = z.object({ content: z.string().trim().min(5).max(1000) }).strict().parse(req.body);
    await AccountFeedback.create({ guestId: guest.guestId, content, expiresAt: new Date(Date.now() + 90 * 86_400_000) });
    res.status(201).json(null);
  });
  router.put('/account/photo/:kind', uploadLimiter, express.raw({ type: 'application/octet-stream', limit: '451kb', inflate: false }), async (req, res) => {
    const auth = await authRequest(req);
    const kind = photoKind.parse(req.params.kind);
    const bytes = encodePhoto(kind, req.body);
    const imageId = randomUUID();
    await ProfileImages.create({ bytes, imageId, guestId: auth.guest.guestId, kind });
    res.json(await update(auth, kind === 'avatar' ? { photo: imageId } : { coverPhoto: imageId, coverPreset: null }, true));
  });
  router.delete('/account/photo/:kind', async (req, res) => {
    const auth = await authRequest(req);
    const kind = photoKind.parse(req.params.kind);
    res.json(await update(auth, kind === 'avatar' ? { photo: null } : { coverPhoto: null, coverPreset: null }, true));
  });
  router.get('/profile-images/:id', async (req, res) => {
    const imageId = guestIdentifier.parse(req.params.id);
    const media = await ProfileImages.findOne({ imageId });
    if (!media || !await Guests.exists({ guestId: media.guestId, sessionStatus: 'active', ...livingIdentity(),
      [media.kind === 'avatar' ? 'photo' : 'coverPhoto']: imageId })) {
      throw new AppError(404, 'PHOTO_NOT_FOUND', 'This profile picture is unavailable.');
    }
    res.set({ 'Cross-Origin-Resource-Policy': 'cross-origin', 'Cache-Control': 'public, max-age=60' });
    res.type('png').send(media.bytes);
  });
  return router;
}
