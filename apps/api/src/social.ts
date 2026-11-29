import { Router, type Request } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { guestIdentifier, objectId, type FriendsPage, type SocialPerson } from '@junction/shared';
import { authRequest, livingIdentity, livingRelationship, publicCard, publicGuest } from './auth.js';
import { AppError } from './errors.js';
import { pairKey, transition, type Relationship, type SocialAction } from './friendship-state.js';
import { Friendships, Guests } from './models.js';
import type { PresenceService } from './presence.js';

const guestFilter = (guestId: string) => ({ guestId, sessionStatus: 'active' as const, ...livingIdentity() });
const related = (guestId: string) => ({ $or: [{ requesterId: guestId }, { recipientId: guestId }] });
const missing = () => new AppError(404, 'SOCIAL_NOT_FOUND', 'This guest or friendship is unavailable.');
const otherId = (row: Pick<Relationship, 'requesterId' | 'recipientId'>, own: string) =>
  row.requesterId === own ? row.recipientId : row.requesterId;
const livePair = (normalizedPairKey: string) => ({ normalizedPairKey, ...livingRelationship() });
const cursorQuery = z.object({ before: objectId.optional() });
const pageSize = 30;
type GuestRecord = NonNullable<Awaited<ReturnType<typeof findGuest>>>;
type RelationshipView = Pick<NonNullable<Awaited<ReturnType<typeof findPair>>>, 'blockedBy' | 'status' | 'recipientId' | 'requestId'>;
function findGuest(id: string) { return Guests.findOne(guestFilter(id)).lean().exec(); }
function findPair(key: string) { return Friendships.findOne(livePair(key)).lean().exec(); }

export async function blockedGuests(guestId: string) {
  const rows = await Friendships.find({ $and: [related(guestId), livingRelationship()], 'blockedBy.0': { $exists: true } })
    .select('requesterId recipientId').lean();
  return new Set(rows.map(row => otherId(row, guestId)));
}

export function socialRouter(presence: PresenceService, notify: (first: string, second: string, blocked: boolean, requested: boolean, accepted: boolean) => void,
  paired: (first: string, second: string) => boolean) {
  const router = Router();
  const canInteract = (first: string, second: string) => presence.shareRoom(first, second) || paired(first, second);
  router.use(['/friends', '/users'], async (req, res, next) => {
    res.locals.guestId = (await authRequest(req)).guest.guestId;
    next();
  });

  function serialize(guest: GuestRecord, row: RelationshipView | null, own: string): SocialPerson {
    const blocked = row?.blockedBy.includes(own) ?? false;
    const privatePair = !!row?.blockedBy.length;
    return {
      ...publicGuest(guest), blocked, accountType: guest.username ? 'Account' : 'Guest',
      ...(privatePair ? { photo: undefined } : { ...publicCard(guest), username: guest.username ?? undefined }),
      bio: privatePair ? '' : guest.bio ?? '',
      language: privatePair ? '' : guest.language ?? '',
      favoriteRooms: privatePair ? [] : guest.favoriteRooms ?? [],
      online: row?.status === 'accepted' && !privatePair && guest.sharePresence
        ? presence.isOnline(guest.guestId) : undefined,
      friendship: row?.requestId && !privatePair && (row.status === 'pending' || row.status === 'accepted') ? {
        id: row.requestId,
        status: row.status, incoming: row.recipientId === own,
      } : null,
    };
  }

  async function mutate(own: string, other: string, action: SocialAction, recordId?: string) {
    if (own === other) throw new AppError(400, 'SELF_ACTION', 'Choose another guest.');
    const normalizedPairKey = pairKey(own, other);
    const [actor, target] = await Promise.all([findGuest(own), findGuest(other)]);
    if (!actor || !target) throw missing();
    const expiries = [actor.expiresAt, target.expiresAt].flatMap(value => value ? [value.getTime()] : []);
    const expiresAt = expiries.length ? new Date(Math.min(...expiries)) : null;
    for (let retry = 0; retry < 4; retry++) {
      const row = await findPair(normalizedPairKey);
      if (recordId && row?.requestId !== recordId) throw missing();
      const sameRoom = canInteract(own, other);
      if ((action === 'request' && !sameRoom && row?.status !== 'pending' && row?.status !== 'accepted') ||
          ((action === 'block' || action === 'unblock') && !sameRoom && !row)) throw missing();

      const current: Relationship = row ? {
        requesterId: row.requesterId, recipientId: row.recipientId, status: row.status,
        blockedBy: row.blockedBy, acceptedAt: row.acceptedAt ?? null, requestedAt: row.requestedAt ?? null,
      } : { requesterId: own, recipientId: other, status: 'cancelled', blockedBy: [], acceptedAt: null, requestedAt: null };
      const next = transition(current, own, other, action, new Date());
      if (next === current) return serialize(target, row, own);
      const update = action === 'request' ? { ...next, requestId: new Types.ObjectId().toHexString() } : next;

      if (!row) {
        try {
          const created = await Friendships.create({ ...update, normalizedPairKey, expiresAt, revision: 0 });
          notify(own, other, created.blockedBy.length > 0, action === 'request', false);
          return serialize(target, created.toObject(), own);
        } catch (error) {
          if (!(error instanceof Error) || !('code' in error) || error.code !== 11000) throw error;
          continue;
        }
      }
      const changed = await Friendships.findOneAndUpdate(
        { _id: row._id, revision: row.revision },
        { $set: update, $inc: { revision: 1 } },
        { returnDocument: 'after' },
      ).lean();
      if (!changed) continue;
      notify(own, other, changed.blockedBy.length > 0, action === 'request' && changed.status === 'pending', action === 'accept');
      return serialize(target, changed, own);
    }
    throw new AppError(409, 'FRIENDSHIP_CHANGED', 'This friendship changed. Refresh and try again.');
  }

  async function listing(req: Request, own: string, kind: 'accepted' | 'pending' | 'blocked'): Promise<FriendsPage> {
    const { before } = cursorQuery.parse(req.query);
    const rows = await Friendships.find({
      $and: [livingRelationship(), kind === 'blocked' ? { blockedBy: own } : { ...related(own), status: kind, blockedBy: { $size: 0 } }],
      ...(before ? { _id: { $lt: new Types.ObjectId(before) } } : {}),
    }).sort({ _id: -1 }).limit(pageSize + 1).lean();
    const page = rows.slice(0, pageSize);
    const guests = await Guests.find({ guestId: { $in: page.map(row => otherId(row, own)) },
      sessionStatus: 'active', ...livingIdentity() }).lean();
    const byId = new Map(guests.map(guest => [guest.guestId, guest]));
    return {
      people: page.flatMap(row => {
        const guest = byId.get(otherId(row, own));
        return guest ? [serialize(guest, row, own)] : [];
      }),
      cursor: rows.length > pageSize ? String(page.at(-1)!._id) : null,
    };
  }

  router.get('/friends', async (req, res) => res.json(await listing(req, res.locals.guestId, 'accepted')));
  router.get('/friends/requests', async (req, res) => {
    const own = res.locals.guestId;
    const page = await listing(req, own, 'pending');
    if (req.query.before) return res.json(page);
    const count = await Friendships.aggregate<{ total: number }>([
      { $match: { recipientId: own, status: 'pending', blockedBy: { $size: 0 }, ...livingRelationship() } },
      { $lookup: { from: Guests.collection.name, localField: 'requesterId', foreignField: 'guestId',
        pipeline: [{ $match: { sessionStatus: 'active', ...livingIdentity() } }, { $project: { _id: 1 } }], as: 'requester' } },
      { $match: { 'requester.0': { $exists: true } } }, { $count: 'total' },
    ]);
    res.json({ ...page, pendingIncoming: count[0]?.total ?? 0 });
  });
  router.get('/users/blocks', async (req, res) => res.json(await listing(req, res.locals.guestId, 'blocked')));
  router.get('/users/:id/profile', async (req, res) => {
    const own: string = res.locals.guestId;
    const id = guestIdentifier.parse(req.params.id);
    const [guest, row] = await Promise.all([findGuest(id), findPair(pairKey(own, id))]);
    if (!guest || row?.blockedBy.includes(id) && !row.blockedBy.includes(own) ||
        (!canInteract(own, id) && !row?.blockedBy.includes(own) &&
          row?.status !== 'pending' && row?.status !== 'accepted')) throw missing();
    res.json(serialize(guest, row, own));
  });
  router.post('/friends/requests', async (req, res) => {
    const { recipientId } = z.object({ recipientId: guestIdentifier }).strict().parse(req.body);
    res.status(200).json(await mutate(res.locals.guestId, recipientId, 'request'));
  });
  async function byId(req: Request, own: string, action: SocialAction) {
    const id = objectId.parse(req.params.id);
    const row = await Friendships.findOne({ requestId: id, $and: [related(own), livingRelationship()] }).lean();
    if (!row) throw missing();
    return mutate(own, otherId(row, own), action, id);
  }
  router.post('/friends/requests/:id/accept', async (req, res) => res.json(await byId(req, res.locals.guestId, 'accept')));
  router.post('/friends/requests/:id/reject', async (req, res) => res.json(await byId(req, res.locals.guestId, 'reject')));
  router.delete('/friends/requests/:id', async (req, res) => res.json(await byId(req, res.locals.guestId, 'cancel')));
  router.delete('/friends/:id', async (req, res) => res.json(await byId(req, res.locals.guestId, 'remove')));
  router.post('/users/:id/block', async (req, res) => res.json(await mutate(res.locals.guestId, guestIdentifier.parse(req.params.id), 'block')));
  router.delete('/users/:id/block', async (req, res) => res.json(await mutate(res.locals.guestId, guestIdentifier.parse(req.params.id), 'unblock')));
  return router;
}
