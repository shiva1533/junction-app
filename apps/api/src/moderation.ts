import { Router } from 'express';
import { guestIdentifier, objectId, roomInput, type Message } from '@junction/shared';
import { z } from 'zod';
import { authRequest, livingIdentity } from './auth.js';
import { config } from './config.js';
import { AppError, forbidden } from './errors.js';
import { Guests, Junctions, Messages, VoiceReports, VoiceRestrictions } from './models.js';
import type { PresenceService } from './presence.js';
import { changeMessage, findRoom, requireMembership } from './rooms.js';
import { generationFilter } from './retention.js';

const moderators = new Set(config.MODERATOR_GUEST_IDS.split(',').map(id => id.trim()).filter(Boolean));
const room = (id: unknown) => roomInput.parse({ roomId: id }).roomId;
export async function requireVoiceAccess(roomId: string, guestId: string) {
  if (await VoiceRestrictions.exists({ roomId, guestId, expiresAt: { $gt: new Date() } })) {
    throw new AppError(403, 'VOICE_RESTRICTED', 'A moderator has restricted your voice access in this Junction.');
  }
}

export function moderationRouter(presence: PresenceService, restrict: (roomId: string, guestId: string) => void,
  paired: (first: string, second: string) => boolean, updated: (message: Message) => Promise<void>,
  moderatorIds: ReadonlySet<string> = moderators) {
  const router = Router();
  router.post('/junctions/:id/reports', async (req, res) => {
    const { guest } = await authRequest(req);
    const roomId = room(req.params.id);
    const { targetId, reason, messageId } = z.object({ targetId: guestIdentifier, reason: z.string().trim().min(5).max(500),
      messageId: objectId.optional() }).strict().parse(req.body);
    const junction = await requireMembership(roomId, guest.guestId);
    const participants = presence.participants(roomId);
    const message = messageId ? await Messages.findOne({ _id: messageId, roomId, senderId: targetId, isDeleted: false,
      ...generationFilter(junction.chatGeneration ?? 0) }).select('content').lean() : null;
    if (guest.guestId === targetId || !participants.some(person => person.guestId === guest.guestId) ||
        (messageId ? !message : !participants.some(person => person.guestId === targetId) && !paired(guest.guestId, targetId))) throw forbidden();
    await VoiceReports.create({ roomId, targetId, reporterId: guest.guestId, reason, messageId,
      evidence: message?.content, expiresAt: new Date(Date.now() + 90 * 86400_000) });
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
    res.json(await VoiceReports.find({ roomId, $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }] })
      .select('targetId reason messageId evidence createdAt').sort({ _id: -1 }).limit(50).lean());
  });
  admin.get('/junctions/:id/settings', async (req, res) => {
    const junction = await findRoom(room(req.params.id));
    res.json({ topic: junction.topic ?? '', slowModeSeconds: junction.slowModeSeconds ?? 0 });
  });
  admin.delete('/junctions/:id/messages/:messageId', async (req, res) => {
    const message = await changeMessage(room(req.params.id), objectId.parse(req.params.messageId), res.locals.moderatorId, undefined, true);
    await updated(message);
    res.json(message);
  });
  admin.patch('/junctions/:id/settings', async (req, res) => {
    const junction = await findRoom(room(req.params.id));
    const patch = z.object({ topic: z.string().trim().max(100), slowModeSeconds: z.number().int().min(0).max(60) }).partial().strict().parse(req.body);
    await Junctions.updateOne({ _id: junction._id }, { $set: patch });
    res.json(null);
  });
  admin.post('/junctions/:id/restrictions', async (req, res) => {
    const roomId = room(req.params.id);
    const { guestId, action } = z.object({ guestId: guestIdentifier, action: z.enum(['kick', 'ban']) }).strict().parse(req.body);
    await findRoom(roomId);
    const target = await Guests.findOne({ guestId, ...livingIdentity() }).select('expiresAt').lean();
    if (!target || guestId === res.locals.moderatorId) throw forbidden();
    const deadline = Date.now() + (action === 'ban' ? 30 * 86400_000 : 300_000);
    const expiresAt = new Date(Math.min(target.expiresAt?.getTime() ?? Infinity, deadline));
    await VoiceRestrictions.updateOne({ roomId, guestId }, { $max: { expiresAt }, $set: { moderatorId: res.locals.moderatorId, action } }, { upsert: true });
    restrict(roomId, guestId);
    res.json(null);
  });
  return router;
}
