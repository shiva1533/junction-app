import { createServer } from 'node:http';
import express, { type ErrorRequestHandler, type Request } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { rateLimit } from 'express-rate-limit';
import mongoose from 'mongoose';
import { objectId, profileUpdate, reactionInput, roomInput, sendInput, type Junction } from '@junction/shared';
import { authRequest, createGuest, ownGuest, publicGuest, revoke, rotate } from './auth.js';
import { config, log, origins } from './config.js';
import { AppError, problem } from './errors.js';
import { Guests, Junctions } from './models.js';
import { MemoryPresence } from './presence.js';
import { realtime } from './realtime.js';
import { socialRouter } from './social.js';
import { findRoom, history, joinRoom, leaveRoom, requireMembership, sendMessage, toggleReaction } from './rooms.js';
import { iceSettings } from './ice.js';
import { moderationRouter, requireVoiceAccess } from './moderation.js';

const routeRoom = (req: Request) => roomInput.parse({ roomId: req.params.id }).roomId;
const secureLimiter = rateLimit({
  windowMs: 60_000, limit: 60, standardHeaders: 'draft-8', legacyHeaders: false,
  handler: (_req, _res, next) => next(new AppError(429, 'RATE_LIMIT', 'Too many requests. Please try again shortly.')),
});

export function createApp(moderators?: ReadonlySet<string>) {
  const app = express();
  const server = createServer(app);
  const presence = new MemoryPresence();
  const rt = realtime(server, presence);
  app.disable('x-powered-by');
  app.set('trust proxy', config.TRUST_PROXY);
  app.use(helmet(), cors({ origin: (origin, done) => done(null, !!origin && origins.has(origin)), credentials: true }));
  app.use(express.json({ limit: '8kb' }), cookieParser());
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
  api.use('/voice', secureLimiter);
  api.use('/messages', secureLimiter);

  api.post('/auth/guest', async (req, res) => { res.status(201).json(await createGuest(req, res)); });
  api.post('/auth/refresh', async (req, res) => { res.json(await rotate(req, res)); });
  api.post('/auth/logout', async (req, res) => {
    const guestId = await revoke(req, res);
    rt.revoke(guestId);
    res.json(null);
  });
  api.get('/auth/session', async (req, res) => { res.json((await authRequest(req)).ownProfile); });
  api.patch('/auth/profile', async (req, res) => {
    const { guest } = await authRequest(req);
    const input = profileUpdate.parse(req.body);
    if (input.favoriteRooms?.length &&
        await Junctions.countDocuments({ slug: { $in: input.favoriteRooms }, isActive: true }) !== input.favoriteRooms.length) {
      throw new AppError(400, 'UNKNOWN_FAVORITE', 'Choose favorite Junctions from the available rooms.');
    }
    const updated = await Guests.findOneAndUpdate({ guestId: guest.guestId, sessionStatus: 'active', expiresAt: { $gt: new Date() } },
      { $set: input }, { returnDocument: 'after' }).lean().orFail();
    rt.updateProfile(publicGuest(updated));
    res.json(ownGuest(updated));
  });

  function serializeRoom(room: Awaited<ReturnType<typeof findRoom>>): Junction {
    return {
      slug: room.slug, city: room.city, name: room.name, description: room.description, category: room.category, image: room.image,
      online: presence.participants(room.slug).length, voice: rt.countVoice(room.slug),
      lastActivityAt: room.lastActivityAt?.toISOString() ?? null,
    };
  }
  api.get('/junctions', async (_req, res) => {
    const rooms = await Junctions.find({ isActive: true }).sort({ city: 1 }).lean();
    res.json({ rooms: rooms.map(serializeRoom), online: presence.count() });
  });
  api.get('/junctions/:id', async (req, res) => {
    res.json(serializeRoom(await findRoom(routeRoom(req))));
  });
  api.post('/junctions/:id/join', secureLimiter, async (req, res) => {
    const { guest } = await authRequest(req);
    const roomId = routeRoom(req);
    await joinRoom(roomId, guest.guestId);
    res.json({ roomId });
  });
  api.post('/junctions/:id/leave', secureLimiter, async (req, res) => {
    const { guest } = await authRequest(req);
    const roomId = routeRoom(req);
    await leaveRoom(roomId, guest.guestId);
    await rt.removeMembership(roomId, guest);
    res.json(null);
  });
  api.get('/junctions/:id/messages', async (req, res) => {
    const { guest } = await authRequest(req);
    res.json(await history(routeRoom(req), guest.guestId, req.query));
  });
  api.post('/messages', async (req, res) => {
    const { guest } = await authRequest(req);
    const { message, created } = await sendMessage(sendInput.parse(req.body), guest);
    if (created) rt.message(message);
    res.status(created ? 201 : 200).json(message);
  });
  api.post('/messages/:id/reactions', async (req, res) => {
    const { guest } = await authRequest(req);
    const message = await toggleReaction(reactionInput.parse({ ...req.body, messageId: objectId.parse(req.params.id) }), guest.guestId);
    rt.reaction(message);
    res.json(message);
  });
  api.get('/voice/config', async (req, res) => {
    const { guest } = await authRequest(req);
    const { roomId } = roomInput.parse(req.query);
    await Promise.all([requireMembership(roomId, guest.guestId), requireVoiceAccess(roomId, guest.guestId)]);
    res.json(iceSettings(guest.guestId));
  });
  api.use(['/friends', '/users', '/moderation', '/junctions/:id/reports'], secureLimiter);
  api.use(moderationRouter(presence, rt.restrictVoice, rt.paired, moderators));
  api.use(socialRouter(presence, rt.notifySocial, rt.paired));
  app.use((_req, _res, next) => next(new AppError(404, 'NOT_FOUND', 'Endpoint unavailable.')));
  const handleError: ErrorRequestHandler = (error, _req, res, _next) => {
    const failure = problem(error);
    if (failure.status >= 500) log.warn({ code: failure.code }, 'Request failed');
    res.status(failure.status).json({ error: { code: failure.code, message: failure.message } });
  };
  app.use(handleError);
  return { app, server, io: rt.io };
}
