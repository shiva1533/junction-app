import { describe, expect, it } from 'vitest';
import { pairKey, transition, type Relationship } from '../apps/api/src/friendship-state.js';
import { profileUpdate } from '@junction/shared';

const now = new Date('2026-11-24T06:00:00Z');
const pending: Relationship = {
  requesterId: 'left', recipientId: 'right', status: 'pending',
  blockedBy: [], requestedAt: now, acceptedAt: null,
};

describe('friendship transitions', () => {
  it('canonicalizes a pair and makes a repeated send idempotent', () => {
    expect(pairKey('left', 'right')).toBe(pairKey('right', 'left'));
    expect(transition(pending, 'left', 'right', 'request', now)).toBe(pending);
    expect(() => transition(pending, 'right', 'left', 'request', now)).toThrow(/changed/i);
  });

  it('restricts responding to the recipient and cancelling to the sender', () => {
    expect(() => transition(pending, 'left', 'right', 'accept', now)).toThrow(/recipient/i);
    expect(() => transition(pending, 'left', 'right', 'reject', now)).toThrow(/recipient/i);
    expect(() => transition(pending, 'right', 'left', 'cancel', now)).toThrow(/sender/i);
    expect(transition(pending, 'left', 'right', 'cancel', now).status).toBe('cancelled');
    expect(transition(pending, 'right', 'left', 'reject', now).status).toBe('rejected');
    const accepted = transition(pending, 'right', 'left', 'accept', now);
    expect(accepted).toMatchObject({ status: 'accepted', acceptedAt: now });
    expect(transition(accepted, 'right', 'left', 'accept', now)).toBe(accepted);
    expect(transition(accepted, 'left', 'right', 'remove', now)).toMatchObject({ status: 'cancelled', acceptedAt: null });
  });

  it('cancels the friendship on block and enforces a block from either guest', () => {
    const blocked = transition(pending, 'right', 'left', 'block', now);
    expect(blocked).toMatchObject({ status: 'cancelled', blockedBy: ['right'] });
    expect(() => transition(blocked, 'left', 'right', 'request', now)).toThrow(/unavailable/i);
    const both = transition(blocked, 'left', 'right', 'block', now);
    expect(transition(both, 'left', 'right', 'unblock', now).blockedBy).toEqual(['right']);
    expect(transition(blocked, 'right', 'left', 'unblock', now).status).toBe('cancelled');
  });

  it('rejects self actions and throttles immediate repeat requests', () => {
    expect(() => transition(pending, 'left', 'left', 'request', now)).toThrow(/another guest/i);
    const rejected = transition(pending, 'right', 'left', 'reject', now);
    expect(() => transition(rejected, 'left', 'right', 'request', now)).toThrow(/wait a minute/i);
    expect(transition(rejected, 'left', 'right', 'request', new Date(now.getTime() + 60_000)).status).toBe('pending');
  });
});

it('validates editable profile fields and rejects identity or role changes', () => {
  const basic = { nickname: 'Guest', avatar: 'moon' };
  expect(profileUpdate.safeParse({ ...basic, language: 'Telugu', favoriteRooms: ['hyderabad'] }).success).toBe(true);
  for (const fields of [{ bio: 'line\u0000' }, { role: 'admin' }, { guestId: 'other' }, { favoriteRooms: ['delhi', 'delhi'] }]) {
    expect(profileUpdate.safeParse({ ...basic, ...fields }).success).toBe(false);
  }
});
