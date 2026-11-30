import { createServer } from 'node:http';
import { randomInt } from 'node:crypto';
import { z } from 'zod';
import express, { type ErrorRequestHandler, type Request } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { rateLimit } from 'express-rate-limit';
import mongoose from 'mongoose';
import { displayName, nickname, objectId, profileUpdate, reactionInput, roomAdmission, roomInput, sendInput, type Junction } from '@junction/shared';
import { authRequest, createGuest, livingIdentity, login, ownGuest, publicGuest, register, revoke, rotate, updatePassword } from './auth.js';
import { config, log, origins } from './config.js';
import { AppError, problem } from './errors.js';
import { Guests, Junctions, RoomBans } from './models.js';
import { MemoryPresence } from './presence.js';
import { realtime } from './realtime.js';
import { socialRouter } from './social.js';
import { changeMessage, findRoom, history, requireMembership, sendMessage, toggleReaction } from './rooms.js';
import { iceSettings } from './ice.js';
import { moderationRouter, requireVoiceAccess } from './moderation.js';
import { customRooms } from './custom-rooms.js';
import { conversations } from './conversations.js';
import { canManageRoom, publicJunctions, roomUnavailable } from './room-access.js';
import { accountSettingsRouter } from './account-settings.js';

const routeRoom = (req: Request) => roomInput.parse({ roomId: req.params.id }).roomId;
const secureLimiter = rateLimit({
  windowMs: 60_000, limit: 60, standardHeaders: 'draft-8', legacyHeaders: false,
  handler: (_req, _res, next) => next(new AppError(429, 'RATE_LIMIT', 'Too many requests. Please try again shortly.')),
});
const accountLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 10, standardHeaders: 'draft-8', legacyHeaders: false,
  handler: (_req, _res, next) => next(new AppError(429, 'RATE_LIMIT', 'Too many account attempts. Try again later.')) });

export function createApp(moderators?: ReadonlySet<string>) {
  const app = express();
  const server = createServer(app);
  const presence = new MemoryPresence();
  const rt = realtime(server, presence);
  app.disable('x-powered-by');
  app.set('trust proxy', config.TRUST_PROXY);
  app.use(helmet(), cors({ origin: (origin, done) => done(null, !!origin && origins.has(origin)), credentials: true }));
  const standardJson = express.json({ limit: '8kb' });
  const imageJson = express.json({ limit: '134kb' });
  app.use((req, res, next) => {
    const withCover = req.method === 'POST' && req.path === '/api/v1/custom-rooms' ||
      req.method === 'PATCH' && /^\/api\/v1\/custom-rooms\/r-[a-f0-9-]{36}$/.test(req.path);
    (withCover ? imageJson : standardJson)(req, res, next);
  }, cookieParser());
  const api = express.Router();
  app.use('/api/v1', api);
  api.get('/health/live', (_req, res) => { res.json({ ok: true }); });
  api.get('/health/ready', (_req, res) => {
    const ready = mongoose.connection.readyState === 1;
    res.status(ready ? 200 : 503).json({ ok: ready });
  });
  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.method !== 'GET' && (!origins.has(req.get('origin') ?? '') || req.get('x-junction-request') !== '1')) {
      return next(new AppError(403, 'ORIGIN_REQUIRED', 'This request must come from an authorized Junction web app.'));
    }
    if (mongoose.connection.readyState !== 1) return next(new AppError(503, 'DATABASE_UNAVAILABLE', 'Database is temporarily unavailable.'));
    next();
  });
  api.use('/auth', secureLimiter);
  api.use('/account', secureLimiter);
  api.use(accountSettingsRouter(rt, accountLimiter));
  api.use('/voice', secureLimiter);
  api.use('/messages', secureLimiter);

  api.post('/auth/guest', async (req, res) => { res.status(201).json(await createGuest(req, res)); });
  api.post('/auth/register', accountLimiter, async (req, res) => {
    const { session, previous } = await register(req, res);
    if (previous) rt.revokeSession(previous);
    rt.revoke(session.guest.guestId);
    res.status(201).json(session);
  });
  api.post('/auth/login', accountLimiter, async (req, res) => {
    const { session, previous } = await login(req, res);
    if (previous) rt.revokeSession(previous);
    res.json(session);
  });
  for (const route of ['password', 'recover']) api.post('/auth/' + route, accountLimiter, async (req, res) => {
    const { session, guestId, previous } = await updatePassword(req, res, route === 'recover');
    if (previous) rt.revokeSession(previous);
    rt.revoke(guestId);
    res.json(session);
  });
  api.post('/auth/refresh', async (req, res) => { res.json(await rotate(req, res)); });
  api.post('/auth/logout', async (req, res) => {
    rt.revokeSession(await revoke(req, res));
    res.json(null);
  });
  api.get('/auth/session', async (req, res) => { res.json((await authRequest(req)).ownProfile); });
  api.patch('/auth/profile', async (req, res) => {
    const { guest, ownProfile } = await authRequest(req);
    const input = profileUpdate.extend({ nickname: ownProfile.username ? displayName : nickname }).parse(req.body);
    if (input.favoriteRooms?.length &&
        await Junctions.countDocuments({ slug: { $in: input.favoriteRooms }, isActive: true, ...publicJunctions }) !== input.favoriteRooms.length) {
      throw new AppError(400, 'UNKNOWN_FAVORITE', 'Choose favorite Junctions from the available rooms.');
    }
    const updated = await Guests.findOneAndUpdate({ guestId: guest.guestId, sessionStatus: 'active', ...livingIdentity() },
      { $set: input, $inc: { settingsVersion: 1 } }, { returnDocument: 'after' }).lean().orFail();
    rt.updateProfile(publicGuest(updated));
    res.json(ownGuest(updated));
  });

  function serializeRoom(room: Awaited<ReturnType<typeof findRoom>>, own?: string, cover = false): Junction {
    return {
      slug: room.slug, city: room.city, name: room.name, description: room.description, category: room.category,
      image: cover && room.coverImage ? room.coverImage : room.image,
      online: presence.participants(room.slug).length, voice: rt.countVoice(room.slug),
      lastActivityAt: room.lastActivityAt?.toISOString() ?? null, topic: room.topic || undefined,
      createdAt: room.createdAt?.toISOString(),
      full: room.kind === 'custom' && room.capacity != null ? rt.occupied(room.slug) >= room.capacity : undefined,
      kind: room.kind ?? undefined, visibility: room.visibility ?? undefined, capacity: room.capacity ?? undefined,
      language: room.language ?? undefined, protected: !!room.protected, theme: room.theme as Junction['theme'],
      owner: !!own && room.creatorId === own, canModerate: !!own && canManageRoom(room, own),
    };
  }
  const publicActive = () => ({ isActive: true, ...publicJunctions,
    $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }] });
  api.get('/junctions', async (req, res) => {
    const { after } = z.object({ after: roomInput.shape.roomId.optional() }).strict().parse(req.query);
    const rows = await Junctions.find({ ...publicActive(), ...(after ? { slug: { $gt: after } } : {}) })
      .sort({ slug: 1 }).limit(121).lean();
    const rooms = rows.slice(0, 120);
    res.json({ rooms: rooms.map(room => ({
      ...serializeRoom(room),
      onlineAvatars: room.protected ? [] : presence.participants(room.slug).slice(0, 3).map(person => person.avatar),
    })), online: presence.count(),
      nextCursor: rows.length > rooms.length ? rooms.at(-1)?.slug : null });
  });
  api.get('/junctions/random', secureLimiter, async (req, res) => {
    const { exclude } = z.object({ exclude: roomInput.shape.roomId.optional() }).strict().parse(req.query);
    const own = req.get('authorization') ? (await authRequest(req)).guest.guestId : undefined;
    const bans = own ? await RoomBans.find({ guestId: own, expiresAt: { $gt: new Date() } }).distinct('roomId') : [];
    if (exclude) bans.push(exclude);
    const rooms = await Junctions.find({ ...publicActive(), protected: { $ne: true }, slug: { $nin: bans } }).lean();
    const eligible = rooms.filter(room => room.kind !== 'custom' || room.capacity == null || rt.occupied(room.slug) < room.capacity);
    if (!eligible.length) throw new AppError(404, 'NO_AVAILABLE_JUNCTION', 'No eligible public Junction is available right now.');
    res.json(serializeRoom(eligible[randomInt(eligible.length)]));
  });
  api.get('/junctions/:id', async (req, res) => {
    const roomId = routeRoom(req);
    const room = await Junctions.findOne({ slug: roomId, isActive: true,
      $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }] }).select('+coverImage').lean();
    if (!room) throw roomUnavailable();
    const own = req.get('authorization') ? (await authRequest(req)).guest.guestId : undefined;
    if (room.visibility === 'private') {
      if (!own) throw roomUnavailable();
      await requireMembership(roomId, own);
    }
    res.json(serializeRoom(room, own, true));
  });
  api.post('/junctions/:id/join', secureLimiter, async (req, res) => {
    const { guest } = await authRequest(req);
    const roomId = routeRoom(req);
    await rt.admit(roomId, guest.guestId, roomAdmission.parse(req.body ?? {}));
    res.json({ roomId });
  });
  api.post('/junctions/:id/leave', secureLimiter, async (req, res) => {
    const { guest } = await authRequest(req);
    const roomId = routeRoom(req);
    await rt.leave(roomId, guest);
    res.json(null);
  });
  api.get('/junctions/:id/messages', async (req, res) => {
    const { guest } = await authRequest(req);
    const roomId = routeRoom(req);
    res.json(await rt.retention.run(roomId, () => history(roomId, guest.guestId, req.query)));
  });
  api.post('/messages', async (req, res) => {
    const { guest } = await authRequest(req);
    const input = sendInput.parse(req.body);
    const { message, created } = await rt.retention.run(input.roomId, async () => {
      if (!presence.participants(input.roomId).some(person => person.guestId === guest.guestId)) {
        throw new AppError(403, 'CHAT_REQUIRED', 'Connect to chat before sending.');
      }
      return sendMessage(input, guest);
    });
    if (created) await rt.message(message);
    res.status(created ? 201 : 200).json(message);
  });
  api.patch('/messages/:id', async (req, res) => {
    const { guest } = await authRequest(req);
    const { roomId, content } = roomInput.extend({ content: sendInput.shape.content }).strict().parse(req.body);
    const message = await changeMessage(roomId, objectId.parse(req.params.id), guest.guestId, content);
    await rt.updated(message);
    res.json(message);
  });
  api.delete('/messages/:id', async (req, res) => {
    const { guest } = await authRequest(req);
    const { roomId } = roomInput.parse(req.query);
    const message = await changeMessage(roomId, objectId.parse(req.params.id), guest.guestId);
    await rt.updated(message);
    res.json(message);
  });
  api.post('/messages/:id/reactions', async (req, res) => {
    const { guest } = await authRequest(req);
    const message = await toggleReaction(reactionInput.parse({ ...req.body, messageId: objectId.parse(req.params.id) }), guest.guestId);
    await rt.reaction(message);
    res.json(message);
  });
  api.get('/voice/config', async (req, res) => {
    const { guest } = await authRequest(req);
    const { roomId } = roomInput.parse(req.query);
    const [room] = await Promise.all([requireMembership(roomId, guest.guestId), requireVoiceAccess(roomId, guest.guestId)]);
    if (room.kind === 'group') throw roomUnavailable();
    res.json(iceSettings(guest.guestId));
  });
  api.use(['/friends', '/users', '/moderation', '/junctions/:id/reports'], secureLimiter);
  api.use(['/conversations', '/custom-rooms'], secureLimiter);
  api.use(customRooms(rt, presence), conversations(rt, presence));
  api.use(moderationRouter(presence, rt.restrictVoice, rt.paired, rt.updated, moderators));
  api.use(socialRouter(presence, rt.notifySocial, rt.paired));
  app.use((_req, _res, next) => next(new AppError(404, 'NOT_FOUND', 'Endpoint unavailable.')));
  const handleError: ErrorRequestHandler = (error, _req, res, _next) => {
    const failure = problem(error);
    if (failure.status >= 500) log.warn({ code: failure.code }, 'Request failed');
    res.status(failure.status).json({ error: { code: failure.code, message: failure.message } });
  };
  app.use(handleError);
  return { app, server, io: rt.io, retention: rt.retention };
}
