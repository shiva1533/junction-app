import { Types } from 'mongoose';
import { z } from 'zod';
import { emojis, objectId, sendInput, reactionInput, type History, type Message } from '@junction/shared';
import { AppError, forbidden } from './errors.js';
import { Junctions, Memberships, Messages } from './models.js';
import { publicGuest } from './auth.js';
import { log } from './config.js';

export async function recordActivity(roomId: string, now = new Date()) {
  await Junctions.updateOne({ slug: roomId }, { $max: { lastActivityAt: now } })
    .catch(() => log.warn('Could not update Junction activity'));
}

export async function findRoom(slug: string) {
  const room = await Junctions.findOne({ slug, isActive: true }).lean();
  if (!room) throw new AppError(404, 'ROOM_NOT_FOUND', 'This Junction is unavailable.');
  return room;
}

export async function requireMembership(roomId: string, userId: string) {
  const [room, membership] = await Promise.all([
    findRoom(roomId), Memberships.exists({ roomId, userId, status: 'joined' }),
  ]);
  if (!membership) throw forbidden();
  return room;
}

export async function joinRoom(roomId: string, userId: string) {
  await findRoom(roomId);
  const now = new Date();
  const patch = { status: 'joined', lastActiveAt: now, leftAt: null };
  await Memberships.updateOne({ roomId, userId }, { $set: { ...patch, joinedAt: now } }, { upsert: true })
    .catch(async error => {
      if (error?.code !== 11000) throw error;
      await Memberships.updateOne({ roomId, userId }, { $set: { ...patch, joinedAt: now } });
    });
  await recordActivity(roomId, now);
}

export async function leaveRoom(roomId: string, userId: string) {
  const now = new Date();
  await Memberships.updateOne({ roomId, userId, status: 'joined' }, { $set: { status: 'left', leftAt: now, lastActiveAt: now } });
}

type StoredMessage = Pick<NonNullable<Awaited<ReturnType<typeof loadMessage>>>,
  '_id' | 'roomId' | 'sender' | 'content' | 'clientMessageId' | 'reactions' | 'replyTo' | 'createdAt' | 'version'>;
function loadMessage(id: string, roomId: string) {
  return Messages.findOne({ _id: id, roomId, isDeleted: false }).lean().exec();
}
function serialize(doc: StoredMessage): Message {
  const reactions: Message['reactions'] = {};
  for (const item of doc.reactions) {
    const emoji = emojis.find(value => value === item.emoji);
    if (emoji) (reactions[emoji] ??= []).push(item.guestId);
  }
  return {
    id: String(doc._id), roomId: doc.roomId, sender: publicGuest(doc.sender),
    content: doc.content, clientMessageId: doc.clientMessageId, reactions,
    replyTo: doc.replyTo ? { id: doc.replyTo.id, nickname: doc.replyTo.nickname, content: doc.replyTo.content } : null,
    createdAt: doc.createdAt.toISOString(), version: doc.version,
  };
}

export async function sendMessage(input: z.infer<typeof sendInput>, guest: Message['sender']) {
  await requireMembership(input.roomId, guest.guestId);
  const filter = { roomId: input.roomId, senderId: guest.guestId, clientMessageId: input.clientMessageId };
  const previous = await Messages.findOne(filter).lean();
  if (previous) return { message: serialize(previous), created: false };
  const target = input.replyTo ? await loadMessage(input.replyTo, input.roomId) : null;
  if (input.replyTo && !target) throw new AppError(404, 'REPLY_NOT_FOUND', 'The referenced message is unavailable.');
  const replyTo = target ? { id: String(target._id), nickname: target.sender.nickname, content: target.content.slice(0, 160) } : null;
  try {
    const doc = await Messages.create({ ...filter, sender: guest, content: input.content, replyTo });
    await recordActivity(input.roomId, doc.createdAt);
    return { message: serialize(doc.toObject()), created: true };
  } catch (error) {
    if (typeof error !== 'object' || error === null || !('code' in error) || error.code !== 11000) throw error;
    const duplicate = await Messages.findOne(filter).lean().orFail();
    return { message: serialize(duplicate), created: false };
  }
}

export async function toggleReaction(input: z.infer<typeof reactionInput>, guestId: string) {
  await requireMembership(input.roomId, guestId);
  for (let attempt = 0; attempt < 6; attempt++) {
    const message = await loadMessage(input.messageId, input.roomId);
    if (!message) throw new AppError(404, 'MESSAGE_NOT_FOUND', 'This message is unavailable.');
    const reactions = message.reactions.map(({ guestId, emoji }) => ({ guestId, emoji }));
    const existing = reactions.findIndex(item => item.guestId === guestId && item.emoji === input.emoji);
    if (existing >= 0) reactions.splice(existing, 1);
    else {
      if (reactions.length >= 250) throw new AppError(409, 'REACTION_LIMIT', 'This message has reached its reaction limit.');
      reactions.push({ guestId, emoji: input.emoji });
    }
    const updated = await Messages.findOneAndUpdate(
      { _id: message._id, roomId: input.roomId, isDeleted: false, version: message.version },
      { $set: { reactions }, $inc: { version: 1 } }, { returnDocument: 'after' },
    ).lean();
    if (updated) return serialize(updated);
  }
  throw new AppError(409, 'REACTION_BUSY', 'Reactions changed concurrently. Please try again.');
}

export async function history(roomId: string, userId: string, query: unknown): Promise<History> {
  await requireMembership(roomId, userId);
  const { before, after } = z.object({ before: objectId.optional(), after: objectId.optional() })
    .refine(value => !(value.before && value.after)).parse(query);
  const docs = await Messages.find({
    roomId, isDeleted: false,
    ...(before ? { _id: { $lt: new Types.ObjectId(before) } } : {}),
    ...(after ? { _id: { $gt: new Types.ObjectId(after) } } : {}),
  }).sort({ _id: after ? 1 : -1 }).limit(41).lean();
  const page = docs.slice(0, 40);
  return { messages: (after ? page : [...page].reverse()).map(serialize), nextCursor: docs.length > 40 ? String(page.at(-1)!._id) : null };
}
