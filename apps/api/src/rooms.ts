import { Types } from 'mongoose';
import { z } from 'zod';
import { emojis, objectId, sendInput, reactionInput, type History, type Message } from '@junction/shared';
import { AppError, forbidden } from './errors.js';
import { Guests, Junctions, Memberships, Messages } from './models.js';
import { livingIdentity, publicGuest } from './auth.js';
import { log } from './config.js';
import { generationFilter } from './retention.js';
import { checkRoomBan, isConversation, roomUnavailable, tokenHash } from './room-access.js';
import { blockedGuests } from './social.js';
import { verifyPassword } from './passwords.js';

export async function recordActivity(roomId: string, now = new Date()) {
  await Junctions.updateOne({ slug: roomId }, { $max: { lastActivityAt: now } })
    .catch(() => log.warn('Could not update Junction activity'));
}

export async function findRoom(slug: string) {
  const room = await Junctions.findOne({ slug, isActive: true, $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }] }).lean();
  if (!room) throw new AppError(404, 'ROOM_NOT_FOUND', 'This Junction is unavailable.');
  return room;
}

export async function requireMembership(roomId: string, userId: string) {
  const [room, membership] = await Promise.all([
    findRoom(roomId), Memberships.exists({ roomId, userId, status: 'joined' }),
  ]);
  if (isConversation(room)) {
    if (!room.memberIds?.includes(userId)) throw roomUnavailable();
    const blocked = await blockedGuests(userId);
    if (room.memberIds.some(id => blocked.has(id))) throw roomUnavailable();
    return room;
  }
  if (!membership) {
    if (room.visibility === 'private') throw roomUnavailable();
    throw forbidden();
  }
  if (room.kind === 'custom') await checkRoomBan(roomId, userId);
  return room;
}

type Credentials = { password?: string; invite?: string };
async function authorizeCustomRoom(room: Awaited<ReturnType<typeof findRoom>>, userId: string, access: Credentials) {
  const roomId = room.slug;
  await checkRoomBan(roomId, userId);
  if (room.creatorId === userId || await Memberships.exists({ roomId, userId, status: 'joined' })) return;
  const secrets = await Junctions.findOne({ slug: roomId, isActive: true }).select('+passwordHash +inviteHash').lean();
  if (!secrets) throw roomUnavailable();
  const validInvite = !!access.invite && secrets.inviteHash === tokenHash(access.invite) &&
    (secrets.inviteExpiresAt?.getTime() ?? 0) > Date.now();
  if (room.visibility === 'private' && !validInvite) throw roomUnavailable();
  if (secrets.passwordHash && !(validInvite && secrets.inviteBypass) &&
      (!access.password || !await verifyPassword(access.password, secrets.passwordHash))) {
    throw new AppError(403, 'ROOM_PASSWORD_REQUIRED', 'Enter the correct room password.');
  }
}

export async function verifyRoomEntry(roomId: string, userId: string, access: Credentials) {
  const room = await findRoom(roomId);
  if (room.kind !== 'custom') throw roomUnavailable();
  await authorizeCustomRoom(room, userId, access);
}

export async function joinRoom(roomId: string, userId: string, access: Credentials = {}, beforeWrite?: (capacity: number) => void) {
  const room = await findRoom(roomId);
  if (isConversation(room)) { await requireMembership(roomId, userId); return; }
  if (room.kind === 'custom') {
    await authorizeCustomRoom(room, userId, access);
    beforeWrite?.(room.capacity ?? 4);
  }
  const now = new Date();
  const patch = { status: 'joined', lastActiveAt: now, leftAt: null };
  await Memberships.updateOne({ roomId, userId }, { $set: { ...patch, joinedAt: now } }, { upsert: true })
    .catch(async error => {
      if (error?.code !== 11000) throw error;
      await Memberships.updateOne({ roomId, userId }, { $set: { ...patch, joinedAt: now } });
    });
  await recordActivity(roomId, now);
  await Guests.updateOne({ guestId: userId }, [{ $set: { recentRooms: {
    $slice: [{ $concatArrays: [[roomId], { $filter: { input: { $ifNull: ['$recentRooms', []] }, cond: { $ne: ['$$this', roomId] } } }] }, 8],
  } } }], { updatePipeline: true });
}

export async function leaveRoom(roomId: string, userId: string) {
  const now = new Date();
  await Memberships.updateOne({ roomId, userId, status: 'joined' }, { $set: { status: 'left', leftAt: now, lastActiveAt: now } });
}

type StoredMessage = Pick<NonNullable<Awaited<ReturnType<typeof loadMessage>>>,
  '_id' | 'roomId' | 'sender' | 'content' | 'clientMessageId' | 'reactions' | 'replyTo' | 'createdAt' | 'version' | 'generation' | 'editedAt' | 'isDeleted'>;
function loadMessage(id: string, roomId: string, generation: number) {
  return Messages.findOne({ _id: id, roomId, ...generationFilter(generation) }).lean().exec();
}
export function nextReactions<T extends { guestId: string; emoji: string }>(existing: readonly T[], selected: T) {
  const unique = new Map(existing.map(item => [item.guestId, item]));
  const previous = unique.get(selected.guestId);
  unique.delete(selected.guestId);
  if (previous?.emoji !== selected.emoji) unique.set(selected.guestId, selected);
  return [...unique.values()];
}
function serialize(doc: StoredMessage, target?: Pick<StoredMessage, 'content' | 'isDeleted'>): Message {
  const reactions: Message['reactions'] = {};
  for (const item of doc.isDeleted ? [] : new Map(doc.reactions.map(item => [item.guestId, item])).values()) {
    const emoji = emojis.find(value => value === item.emoji);
    if (emoji) (reactions[emoji] ??= []).push(item.guestId);
  }
  return {
    id: String(doc._id), roomId: doc.roomId, sender: publicGuest(doc.sender),
    content: doc.isDeleted ? '' : doc.content, clientMessageId: doc.clientMessageId, reactions,
    replyTo: !doc.isDeleted && doc.replyTo ? { id: doc.replyTo.id, nickname: doc.replyTo.nickname,
      content: target && !target.isDeleted ? target.content.slice(0, 160) : 'Message unavailable' } : null,
    createdAt: doc.createdAt.toISOString(), version: doc.version, generation: doc.generation ?? 0,
    editedAt: doc.editedAt?.toISOString(), deleted: doc.isDeleted || undefined,
  };
}

async function messageView(doc: StoredMessage, generation: number) {
  const [parent, sender] = await Promise.all([
    doc.replyTo && objectId.safeParse(doc.replyTo.id).success ? loadMessage(doc.replyTo.id, doc.roomId, generation) : null,
    Guests.findOne({ guestId: doc.sender.guestId, sessionStatus: 'active', ...livingIdentity() })
      .select('guestId nickname avatar photo settingsVersion').lean(),
  ]);
  const message = serialize(doc, parent ?? undefined);
  return sender ? { ...message, sender: publicGuest(sender) } : message;
}

export async function sendMessage(input: z.infer<typeof sendInput>, guest: Message['sender']) {
  const room = await requireMembership(input.roomId, guest.guestId);
  const generation = room.chatGeneration ?? 0;
  const key = { roomId: input.roomId, senderId: guest.guestId, clientMessageId: input.clientMessageId };
  const filter = { ...key, ...generationFilter(generation) };
  const previous = await Messages.findOne(filter).lean();
  if (previous) return { message: await messageView(previous, generation), created: false };
  if (room.slowModeSeconds && await Messages.exists({ roomId: input.roomId, senderId: guest.guestId, ...generationFilter(generation),
    createdAt: { $gt: new Date(Date.now() - room.slowModeSeconds * 1000) } })) {
    throw new AppError(429, 'SLOW_MODE', 'Slow mode is on. Wait before sending another message.');
  }
  const target = input.replyTo ? await loadMessage(input.replyTo, input.roomId, generation) : null;
  if (input.replyTo && (!target || target.isDeleted)) throw new AppError(404, 'REPLY_NOT_FOUND', 'The referenced message is unavailable.');
  const replyTo = target ? { id: String(target._id), nickname: target.sender.nickname, content: '' } : null;
  try {
    const doc = await Messages.create({ ...key, generation, sender: guest, content: input.content, replyTo });
    await recordActivity(input.roomId, doc.createdAt);
    return { message: { ...serialize(doc.toObject(), target ?? undefined), sender: guest }, created: true };
  } catch (error) {
    if (typeof error !== 'object' || error === null || !('code' in error) || error.code !== 11000) throw error;
    const duplicate = await Messages.findOne(filter).lean();
    if (!duplicate) throw new AppError(409, 'CHAT_RESET', 'This chat was cleared. Send a new message to try again.');
    return { message: await messageView(duplicate, generation), created: false };
  }
}

export async function toggleReaction(input: z.infer<typeof reactionInput>, guestId: string) {
  const generation = (await requireMembership(input.roomId, guestId)).chatGeneration ?? 0;
  for (let attempt = 0; attempt < 6; attempt++) {
    const message = await loadMessage(input.messageId, input.roomId, generation);
    if (!message || message.isDeleted) throw new AppError(404, 'MESSAGE_NOT_FOUND', 'This message is unavailable.');
    const reactions = nextReactions(message.reactions.map(({ guestId, emoji }) => ({ guestId, emoji })), { guestId, emoji: input.emoji });
    if (reactions.length > 250) throw new AppError(409, 'REACTION_LIMIT', 'This message has reached its reaction limit.');
    const updated = await Messages.findOneAndUpdate(
      { _id: message._id, roomId: input.roomId, isDeleted: false, version: message.version },
      { $set: { reactions }, $inc: { version: 1 } }, { returnDocument: 'after' },
    ).lean();
    if (updated) return messageView(updated, generation);
  }
  throw new AppError(409, 'REACTION_BUSY', 'Reactions changed concurrently. Please try again.');
}

export async function history(roomId: string, userId: string, query: unknown): Promise<History> {
  const generation = (await requireMembership(roomId, userId)).chatGeneration ?? 0;
  const { before, after } = z.object({ before: objectId.optional(), after: objectId.optional() })
    .refine(value => !(value.before && value.after)).parse(query);
  const docs = await Messages.find({
    roomId, ...generationFilter(generation),
    ...(before ? { _id: { $lt: new Types.ObjectId(before) } } : {}),
    ...(after ? { _id: { $gt: new Types.ObjectId(after) } } : {}),
  }).sort({ _id: after ? 1 : -1 }).limit(41).lean();
  const page = docs.slice(0, 40);
  const ids = [...new Set(page.flatMap(doc => doc.replyTo && objectId.safeParse(doc.replyTo.id).success ? [doc.replyTo.id] : []))];
  const [parents, senders] = await Promise.all([
    ids.length ? Messages.find({ _id: { $in: ids }, roomId, ...generationFilter(generation) }).select('content isDeleted').lean() : [],
    page.length ? Guests.find({ guestId: { $in: [...new Set(page.map(doc => doc.senderId))] },
      sessionStatus: 'active', ...livingIdentity() }).select('guestId nickname avatar photo settingsVersion').lean() : [],
  ]);
  const byId = new Map(parents.map(parent => [String(parent._id), parent]));
  const profiles = new Map(senders.map(sender => [sender.guestId, publicGuest(sender)]));
  return { messages: (after ? page : [...page].reverse()).map(doc => {
    const message = serialize(doc, byId.get(doc.replyTo?.id ?? ''));
    return { ...message, sender: profiles.get(doc.senderId) ?? message.sender };
  }),
    nextCursor: docs.length > 40 ? String(page.at(-1)!._id) : null, generation };
}

export async function changeMessage(roomId: string, id: string, guestId: string, content?: string, moderator = false) {
  const room = moderator ? await findRoom(roomId) : await requireMembership(roomId, guestId);
  if (moderator && room.visibility === 'private') await requireMembership(roomId, guestId);
  const generation = room.chatGeneration ?? 0;
  const edit = content !== undefined;
  const filter = { _id: id, roomId, ...generationFilter(generation), isDeleted: false,
    ...(!moderator || edit ? { senderId: guestId } : {}),
    ...(edit ? { createdAt: { $gte: new Date(Date.now() - 15 * 60_000) } } : {}),
  };
  const updated = await Messages.findOneAndUpdate(filter, {
    $set: edit ? { content, editedAt: new Date() } : { content: '', isDeleted: true, reactions: [], replyTo: null },
    $inc: { version: 1 },
  }, { returnDocument: 'after' }).lean();
  if (!updated) throw new AppError(403, 'MESSAGE_CHANGE_DENIED', 'The message is unavailable or the edit window has ended.');
  if (!edit) await Messages.updateMany({ roomId, 'replyTo.id': id }, { $set: { 'replyTo.content': '' } })
    .catch(() => log.warn('Legacy reply text cleanup failed'));
  return messageView(updated, generation);
}
