import type { Friendship } from '@junction/shared';
import { AppError } from './errors.js';

export type SocialAction = 'request' | 'accept' | 'reject' | 'cancel' | 'remove' | 'block' | 'unblock';
export type Relationship = {
  requesterId: string;
  recipientId: string;
  status: Friendship['status'];
  blockedBy: string[];
  acceptedAt: Date | null;
  requestedAt: Date | null;
};

export function pairKey(first: string, second: string) {
  return [first, second].sort().join(':');
}

export function transition(current: Relationship, actor: string, other: string, action: SocialAction, now: Date): Relationship {
  if (actor === other) throw new AppError(400, 'SELF_ACTION', 'Choose another guest.');
  if (action === 'block') {
    if (current.blockedBy.includes(actor)) return current;
    return { ...current, blockedBy: [...current.blockedBy, actor], status: 'cancelled', acceptedAt: null };
  }
  if (action === 'unblock') {
    if (!current.blockedBy.includes(actor)) return current;
    return { ...current, blockedBy: current.blockedBy.filter(id => id !== actor) };
  }
  if (current.blockedBy.length) throw new AppError(403, 'FRIENDSHIP_UNAVAILABLE', 'This friendship action is unavailable.');

  const conflict = () => new AppError(409, 'FRIENDSHIP_CHANGED', 'This friendship has changed. Refresh and try again.');
  if (action === 'request') {
    if (current.status === 'accepted' || current.status === 'pending' && current.requesterId === actor) return current;
    if (current.status === 'pending') throw conflict();
    if (current.requestedAt && now.getTime() - current.requestedAt.getTime() < 60_000) {
      throw new AppError(429, 'FRIEND_REQUEST_COOLDOWN', 'Wait a minute before sending another request to this guest.');
    }
    return { ...current, requesterId: actor, recipientId: other, status: 'pending', requestedAt: now, acceptedAt: null };
  }
  if (action === 'accept' || action === 'reject') {
    if (current.recipientId !== actor) throw new AppError(403, 'FRIEND_REQUEST_RECIPIENT', 'Only the recipient can respond.');
    const status = action === 'accept' ? 'accepted' : 'rejected';
    if (current.status === status) return current;
    if (current.status !== 'pending') throw conflict();
    return { ...current, status, acceptedAt: action === 'accept' ? now : null };
  }
  if (action === 'cancel' && current.requesterId !== actor) {
    throw new AppError(403, 'FRIEND_REQUEST_SENDER', 'Only the sender can cancel this request.');
  }
  if (current.status === 'cancelled') return current;
  if (current.status !== (action === 'cancel' ? 'pending' : 'accepted')) throw conflict();
  return { ...current, status: 'cancelled', acceptedAt: null };
}
