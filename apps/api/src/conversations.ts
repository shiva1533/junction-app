import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { avatars, guestIdentifier, objectId, roomInput, type Conversation } from '@junction/shared';
import { authRequest, livingIdentity, livingRelationship, publicGuest } from './auth.js';
import { AppError, forbidden } from './errors.js';
import { pairKey } from './friendship-state.js';
import { Friendships, Guests, Junctions, Memberships, Messages } from './models.js';
import type { PresenceService } from './presence.js';
import type { realtime } from './realtime.js';
import { conversationKinds, isConversation, roomUnavailable } from './room-access.js';
import { requireMembership } from './rooms.js';
import { blockedGuests } from './social.js';

const available = { isActive: true, kind: { $in: conversationKinds } };
const roomIdInput = roomInput.shape.roomId;
const groupInput = z.object({ name: z.string().trim().min(2).max(40), avatar: z.enum(avatars),
  members: z.array(guestIdentifier).min(1).max(19) }).strict();
const createInput = z.discriminatedUnion('kind', [
  groupInput.extend({ kind: z.literal('group') }), z.object({ kind: z.literal('direct'), guestId: guestIdentifier }).strict(),
]);

export async function requireFriend(first: string, second: string) {
  if (first === second || !await Friendships.exists({ normalizedPairKey: pairKey(first, second), status: 'accepted',
    blockedBy: { $size: 0 }, ...livingRelationship() }) ||
    !await Guests.exists({ guestId: second, sessionStatus: 'active', ...livingIdentity() })) {
    throw new AppError(403, 'FRIEND_REQUIRED', 'Choose an available friend.');
  }
}

export function conversations(rt: ReturnType<typeof realtime>, presence: PresenceService) {
  const router = Router();
  router.use('/conversations', async (req, res, next) => {
    res.locals.guest = (await authRequest(req)).guest;
    next();
  });
  router.get('/conversations', async (_req, res) => {
    const own: string = res.locals.guest.guestId;
    const denied = await blockedGuests(own);
    const rows = await Junctions.find({ ...available, memberIds: own }).sort({ lastActivityAt: -1, _id: -1 }).limit(60).lean();
    const accessible = rows.filter(room => room.memberIds?.every(id => !denied.has(id)));
    const members = await Guests.find({ guestId: { $in: [...new Set(accessible.flatMap(room => room.memberIds ?? []))] },
      sessionStatus: 'active', ...livingIdentity() }).lean();
    const people = new Map(members.map(person => [person.guestId, person]));
    const receipts = await Memberships.find({ roomId: { $in: accessible.map(room => room.slug) },
      userId: { $in: [...new Set([own, ...people.keys()])] } }).select('roomId userId lastReadId muted').lean();
    const progress = new Map(receipts.map(receipt => [receipt.roomId + ':' + receipt.userId, receipt]));
    const result = await Promise.all(accessible.map(async (room): Promise<Conversation | null> => {
      const ids = room.memberIds ?? [];
      const other = ids.find(id => id !== own);
      const peer = other ? people.get(other) : undefined;
      const direct = room.kind === 'direct';
      if (direct && !peer) return null;
      const ownReceipt = progress.get(room.slug + ':' + own);
      const lastRead = ownReceipt?.lastReadId;
      const peerProgress = ids.filter(id => id !== own && people.has(id)).map(id => progress.get(room.slug + ':' + id)?.lastReadId ?? '');
      const peerRead = peerProgress.length && peerProgress.every(Boolean) ? peerProgress.sort()[0] : undefined;
      const [last, unread] = await Promise.all([
        Messages.findOne({ roomId: room.slug, isDeleted: false }).sort({ _id: -1 }).select('content createdAt').lean(),
        Messages.countDocuments({ roomId: room.slug, isDeleted: false, senderId: { $ne: own },
          ...(lastRead ? { _id: { $gt: new Types.ObjectId(lastRead) } } : {}) }),
      ]);
      return { id: room.slug, kind: direct ? 'direct' : 'group', name: direct && peer ? peer.nickname : room.name,
        avatar: direct && peer ? peer.avatar : room.avatar ?? 'moon', owner: !direct && room.creatorId === own,
        online: direct && peer?.sharePresence ? presence.isOnline(peer.guestId) : undefined,
        members: ids.flatMap(id => { const profile = people.get(id); return profile ? [publicGuest(profile)] : []; }),
        last: last ? { content: last.content, createdAt: last.createdAt.toISOString() } : undefined, unread,
        peerRead, muted: !!ownReceipt?.muted,
      };
    }));
    const blockedGroups: Conversation[] = rows.filter(room => room.kind === 'group' && room.memberIds?.some(id => denied.has(id)))
      .map(room => ({ id: room.slug, kind: 'group', name: room.name, avatar: room.avatar ?? 'moon', members: [],
        unread: 0, owner: false, blocked: true }));
    res.json([...result.filter(Boolean), ...blockedGroups]);
  });
  router.post('/conversations', async (req, res) => {
    const own: string = res.locals.guest.guestId;
    const input = createInput.parse(req.body);
    const targets = input.kind === 'direct' ? [input.guestId] : [...new Set(input.members)];
    await Promise.all(targets.map(id => requireFriend(own, id)));
    const ids = [own, ...targets];
    if (input.kind === 'group') {
      const blocks = await Promise.all(targets.map(blockedGuests));
      if (blocks.some(denied => ids.some(id => denied.has(id)))) throw forbidden();
    }
    if (input.kind === 'direct') {
      const current = await Junctions.findOne({ directKey: pairKey(own, input.guestId) }).select('slug').lean();
      if (current) { res.json({ roomId: current.slug }); return; }
    }
    if (await Junctions.countDocuments({ ...available, memberIds: own }) >= 60) throw new AppError(409, 'CONVERSATION_LIMIT', 'You have reached the conversation limit.');
    const slug = 'dm-' + randomUUID();
    const fields = { slug, kind: input.kind, memberIds: ids, visibility: 'private' as const, creatorId: own,
      name: input.kind === 'group' ? input.name : 'Direct conversation', description: '', category: 'Messages', city: 'Private',
      image: '/junction.svg', avatar: input.kind === 'group' ? input.avatar : 'moon', lastActivityAt: new Date() };
    if (input.kind === 'direct') {
      const directKey = pairKey(own, input.guestId);
      const saved = await Junctions.findOneAndUpdate({ directKey }, { $setOnInsert: fields },
        { upsert: true, returnDocument: 'after' }).lean().catch(async error => {
        if (error?.code !== 11000) throw error;
        return Junctions.findOne({ directKey }).lean().orFail();
      });
      rt.changed(saved!.slug, ids);
      res.json({ roomId: saved!.slug });
    } else {
      await Junctions.create(fields);
      rt.changed(slug, ids);
      res.status(201).json({ roomId: slug });
    }
  });
  router.post('/conversations/:id/read', async (req, res) => {
    const own: string = res.locals.guest.guestId;
    const roomId = roomIdInput.parse(req.params.id);
    const { messageId } = z.object({ messageId: objectId }).strict().parse(req.body);
    await rt.retention.run(roomId, async () => {
      const room = await requireMembership(roomId, own);
      if (!room.memberIds || !await Messages.exists({ _id: messageId, roomId })) throw roomUnavailable();
      const now = new Date();
      const receipt = await Memberships.updateOne({ roomId, userId: own }, [{ $set: {
        lastReadId: { $max: [{ $ifNull: ['$lastReadId', ''] }, messageId] },
        status: 'joined', joinedAt: { $ifNull: ['$joinedAt', now] }, lastActiveAt: { $ifNull: ['$lastActiveAt', now] },
      } }], { upsert: true, timestamps: false, updatePipeline: true });
      if (receipt.modifiedCount || receipt.upsertedCount) rt.changed(roomId, room.memberIds);
    });
    res.json(null);
  });
  router.patch('/conversations/:id/notifications', async (req, res) => {
    const own: string = res.locals.guest.guestId;
    const roomId = roomIdInput.parse(req.params.id);
    const { muted } = z.object({ muted: z.boolean() }).strict().parse(req.body);
    await rt.retention.run(roomId, async () => {
      if (!isConversation(await requireMembership(roomId, own))) throw roomUnavailable();
      const now = new Date();
      await Memberships.updateOne({ roomId, userId: own }, {
        $set: { muted }, $setOnInsert: { status: 'joined', joinedAt: now, lastActiveAt: now },
      }, { upsert: true });
    });
    rt.changed(roomId, [own]);
    res.json({ muted });
  });
  router.patch('/conversations/:id/members', async (req, res) => {
    const own: string = res.locals.guest.guestId;
    const roomId = roomIdInput.parse(req.params.id);
    const { action, guestId } = z.object({ action: z.enum(['add', 'remove', 'leave']), guestId: guestIdentifier.optional() }).strict().parse(req.body);
    const target = action === 'leave' ? own : guestIdentifier.parse(guestId);
    await rt.retention.run(roomId, async () => {
      const room = await Junctions.findOne({ ...available, slug: roomId, kind: 'group', memberIds: own }).lean();
      if (!room?.memberIds) throw roomUnavailable();
      if (action !== 'leave' && (room.creatorId !== own || target === own)) throw forbidden();
      let next = room.memberIds.filter(id => id !== target);
      if (action === 'add') {
        if (room.memberIds.includes(target)) return;
        if (room.memberIds.length >= 20) throw new AppError(409, 'GROUP_FULL', 'This group is full.');
        await requireFriend(own, target);
        if (await Junctions.countDocuments({ ...available, memberIds: target }) >= 60) throw forbidden();
        const denied = await blockedGuests(target);
        if (room.memberIds.some(id => denied.has(id))) throw forbidden();
        next = [...room.memberIds, target];
      }
      await Junctions.updateOne({ _id: room._id }, { $set: { memberIds: next, isActive: !!next.length,
        creatorId: target === room.creatorId ? next[0] ?? null : room.creatorId } });
      if (action !== 'add') {
        await Memberships.deleteOne({ roomId, userId: target });
        const person = await Guests.findOne({ guestId: target }).lean();
        if (person) void rt.eject(roomId, publicGuest(person)).catch(() => {});
      }
      rt.changed(roomId, [...new Set([...room.memberIds, ...next])]);
    });
    res.json(null);
  });
  return router;
}
