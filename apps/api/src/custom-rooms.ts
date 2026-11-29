import { randomBytes, randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { customRoomInput, guestIdentifier, roomAdmission, roomInput } from '@junction/shared';
import { authRequest, publicGuest } from './auth.js';
import { config } from './config.js';
import { AppError, forbidden } from './errors.js';
import { Guests, Junctions, Memberships, RoomBans } from './models.js';
import { hashPassword } from './passwords.js';
import { canManageRoom, roomUnavailable, tokenHash, validateCover } from './room-access.js';
import type { realtime } from './realtime.js';
import type { PresenceService } from './presence.js';
import { verifyRoomEntry } from './rooms.js';

const slugInput = roomInput.shape.roomId;
const editRoom = customRoomInput.pick({ name: true, description: true, capacity: true, theme: true, language: true, category: true })
  .extend({ password: customRoomInput.shape.password.nullable(), coverImage: customRoomInput.shape.coverImage.nullable(),
    slowModeSeconds: z.number().int().min(0).max(60) }).partial().strict();

export function customRooms(rt: ReturnType<typeof realtime>, presence: PresenceService) {
  const router = Router();
  const creations = new Map<string, Promise<unknown>>();
  router.get('/custom-rooms/cities', async (_req, res) => {
    res.json(await Junctions.find({ kind: { $exists: false }, isActive: true }).select('slug city -_id').sort({ city: 1 }).lean());
  });
  router.get('/custom-rooms/mine', async (req, res) => {
    const { guest } = await authRequest(req);
    const rooms = await Junctions.find({ kind: 'custom', $or: [{ creatorId: guest.guestId }, { moderatorIds: guest.guestId }] })
      .select('slug name visibility status creatorId capacity').sort({ createdAt: -1, slug: 1 }).limit(25).lean();
    res.json(rooms.map(room => ({ slug: room.slug, name: room.name, visibility: room.visibility, status: room.status,
      owner: room.creatorId === guest.guestId, online: presence.participants(room.slug).length, voice: rt.countVoice(room.slug), capacity: room.capacity })));
  });
  router.post('/custom-rooms/:id/verify', async (req, res) => {
    const { guest } = await authRequest(req);
    const roomId = slugInput.parse(req.params.id);
    const credentials = roomAdmission.parse(req.body ?? {});
    await verifyRoomEntry(roomId, guest.guestId, credentials);
    res.json(null);
  });
  router.post('/custom-rooms', async (req, res) => {
    const { guest } = await authRequest(req);
    const input = customRoomInput.parse(req.body);
    const coverImage = validateCover(input.coverImage);
    const task = (creations.get(guest.guestId) ?? Promise.resolve()).catch(() => {}).then(async () => {
      const city = await Junctions.findOne({ slug: input.city, kind: { $exists: false }, isActive: true }).select('city image').lean();
      if (!city) throw new AppError(400, 'CITY_INVALID', 'Choose an existing Junction city.');
      if (await Junctions.countDocuments({ kind: 'custom', creatorId: guest.guestId, createdAt: { $gt: new Date(Date.now() - 86400000) } }) >= config.ROOM_CREATIONS_PER_DAY) {
        throw new AppError(429, 'ROOM_CREATE_LIMIT', 'You have reached your room creation limit for today.');
      }
      const { password, ...details } = input;
      const passwordHash = password ? await hashPassword(password) : undefined;
      const slug = 'r-' + randomUUID();
      const emptyAt = new Date();
      await Junctions.create({ ...details, slug, city: city.city, image: city.image, coverImage,
        protected: !!passwordHash, passwordHash, kind: 'custom', creatorId: guest.guestId,
        status: 'empty', emptyAt, expiresAt: new Date(emptyAt.getTime() + config.CUSTOM_ROOM_IDLE_MS) });
      return slug;
    });
    creations.set(guest.guestId, task);
    try { res.status(201).json({ roomId: await task }); }
    finally { if (creations.get(guest.guestId) === task) creations.delete(guest.guestId); }
  });
  async function managed(roomId: string, id: string, ownerOnly: boolean) {
    const room = await Junctions.findOne({ slug: roomId, isActive: true, kind: 'custom' }).lean();
    if (!room || (ownerOnly ? room.creatorId !== id : !canManageRoom(room, id))) throw roomUnavailable();
    return room;
  }
  router.patch('/custom-rooms/:id', async (req, res) => {
    const roomId = slugInput.parse(req.params.id);
    const { guest } = await authRequest(req);
    const { password, coverImage, ...settings } = editRoom.parse(req.body);
    await managed(roomId, guest.guestId, true);
    const passwordHash = password ? await hashPassword(password) : null;
    const cover = validateCover(coverImage ?? undefined);
    await rt.retention.run(roomId, async () => {
      const room = await managed(roomId, guest.guestId, true);
      if (settings.capacity !== undefined && settings.capacity < rt.occupied(roomId)) {
        throw new AppError(409, 'ROOM_FULL', 'Capacity cannot be lower than current participants and reservations.');
      }
      await Junctions.updateOne({ _id: room._id }, { $set: { ...settings,
        ...(password !== undefined ? { passwordHash, protected: !!passwordHash, inviteHash: null, inviteBypass: false } : {}),
        ...(coverImage !== undefined ? { coverImage: cover ?? null } : {}),
      } });
    });
    res.json(null);
  });
  router.post('/custom-rooms/:id/invite', async (req, res) => {
    const { guest } = await authRequest(req);
    const roomId = slugInput.parse(req.params.id);
    const { bypass } = z.object({ bypass: z.boolean().default(false) }).strict().parse(req.body);
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + 86400000);
    await rt.retention.run(roomId, async () => {
      const room = await managed(roomId, guest.guestId, true);
      await Junctions.updateOne({ _id: room._id }, { $set: { inviteHash: tokenHash(token), inviteExpiresAt: expiresAt, inviteBypass: bypass } });
    });
    res.json({ token, expiresAt });
  });
  router.delete('/custom-rooms/:id/invite', async (req, res) => {
    const { guest } = await authRequest(req);
    const roomId = slugInput.parse(req.params.id);
    await rt.retention.run(roomId, async () => {
      const room = await managed(roomId, guest.guestId, true);
      await Junctions.updateOne({ _id: room._id }, { $unset: { inviteHash: 1, inviteExpiresAt: 1, inviteBypass: 1 } });
    });
    res.json(null);
  });
  router.post('/custom-rooms/:id/members/:guestId', async (req, res) => {
    const roomId = slugInput.parse(req.params.id);
    const targetId = guestIdentifier.parse(req.params.guestId);
    const { guest } = await authRequest(req);
    const { action } = z.object({ action: z.enum(['kick', 'ban', 'moderator', 'unmoderator']) }).strict().parse(req.body);
    const role = action === 'moderator' || action === 'unmoderator';
    const room = await managed(roomId, guest.guestId, role);
    if (targetId === room.creatorId || targetId === guest.guestId ||
        (!role && room.creatorId !== guest.guestId && room.moderatorIds?.includes(targetId))) throw forbidden();
    if (action !== 'unmoderator' && !await Memberships.exists({ roomId, userId: targetId, status: 'joined' })) throw forbidden();
    if (role) {
      await Junctions.updateOne({ _id: room._id }, action === 'moderator' ? { $addToSet: { moderatorIds: targetId } } : { $pull: { moderatorIds: targetId } });
    } else {
      const target = await Guests.findOne({ guestId: targetId }).lean();
      if (!target) throw forbidden();
      await rt.retention.run(roomId, async () => {
        await RoomBans.updateOne({ roomId, guestId: targetId }, { $max: { expiresAt: new Date(Date.now() + (action === 'ban' ? 3600000 : 60000)) } }, { upsert: true });
        await Memberships.updateOne({ roomId, userId: targetId }, { $set: { status: 'left' } });
      });
      await rt.eject(roomId, publicGuest(target));
    }
    res.json(null);
  });
  router.delete('/custom-rooms/:id', async (req, res) => {
    const roomId = slugInput.parse(req.params.id);
    const { guest } = await authRequest(req);
    await rt.retention.run(roomId, async () => {
      const room = await managed(roomId, guest.guestId, true);
      await Junctions.updateOne({ _id: room._id }, { $set: { isActive: false, status: 'closed', chatEmptyAt: new Date() },
        $unset: { inviteHash: 1 } });
    });
    await rt.closeRoom(roomId);
    res.json(null);
  });
  return router;
}
