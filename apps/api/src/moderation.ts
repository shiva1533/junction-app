import { Router } from 'express';
import { guestIdentifier, roomInput } from '@junction/shared';
import { z } from 'zod';
import { authRequest } from './auth.js';
import { config } from './config.js';
import { AppError, forbidden } from './errors.js';
import { Guests, VoiceReports, VoiceRestrictions } from './models.js';
import type { PresenceService } from './presence.js';
import { findRoom, requireMembership } from './rooms.js';

const moderators = new Set(config.MODERATOR_GUEST_IDS.split(',').map(id => id.trim()).filter(Boolean));
const room = (id: unknown) => roomInput.parse({ roomId: id }).roomId;
export async function requireVoiceAccess(roomId: string, guestId: string) {
  if (await VoiceRestrictions.exists({ roomId, guestId, expiresAt: { $gt: new Date() } })) {
    throw new AppError(403, 'VOICE_RESTRICTED', 'A moderator has restricted your voice access in this Junction.');
  }
}

export function moderationRouter(presence: PresenceService, restrict: (roomId: string, guestId: string) => void,
  paired: (first: string, second: string) => boolean, moderatorIds: ReadonlySet<string> = moderators) {
  const router = Router();
  router.post('/junctions/:id/reports', async (req, res) => {
    const { guest } = await authRequest(req);
    const roomId = room(req.params.id);
    const { targetId, reason } = z.object({ targetId: guestIdentifier, reason: z.string().trim().min(5).max(500) }).strict().parse(req.body);
    await requireMembership(roomId, guest.guestId);
    const participants = presence.participants(roomId);
    if (guest.guestId === targetId || !participants.some(person => person.guestId === guest.guestId) ||
        (!participants.some(person => person.guestId === targetId) && !paired(guest.guestId, targetId))) throw forbidden();
    await VoiceReports.create({ roomId, targetId, reporterId: guest.guestId, reason });
    res.status(201).json(null);
  });
  const admin = Router();
  router.get('/moderation/access', async (req, res) => {
    const { guest } = await authRequest(req);
    res.json({ allowed: moderatorIds.has(guest.guestId) });
  });
  router.use('/moderation', admin);
  admin.use(async (req, res, next) => {
    const { guest } = await authRequest(req);
    if (!moderatorIds.has(guest.guestId)) throw forbidden();
    res.locals.moderatorId = guest.guestId;
    next();
  });
  admin.get('/junctions/:id/reports', async (req, res) => {
    const roomId = room(req.params.id);
    res.json(await VoiceReports.find({ roomId }).sort({ _id: -1 }).limit(50).lean());
  });
  admin.post('/junctions/:id/restrictions', async (req, res) => {
    const roomId = room(req.params.id);
    const { guestId, action } = z.object({ guestId: guestIdentifier, action: z.enum(['kick', 'ban']) }).strict().parse(req.body);
    await findRoom(roomId);
    const target = await Guests.findOne({ guestId, expiresAt: { $gt: new Date() } }).select('expiresAt').lean();
    if (!target || guestId === res.locals.moderatorId) throw forbidden();
    const expiresAt = action === 'ban' ? target.expiresAt : new Date(Math.min(target.expiresAt.getTime(), Date.now() + 300_000));
    await VoiceRestrictions.updateOne({ roomId, guestId }, { $max: { expiresAt }, $set: { moderatorId: res.locals.moderatorId, action } }, { upsert: true });
    restrict(roomId, guestId);
    res.json(null);
  });
  return router;
}
