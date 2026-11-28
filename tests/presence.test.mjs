import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryPresence } from '../apps/api/src/presence.ts';

const shiva = { guestId: 'guest-a', nickname: 'Guest 101', avatar: 'moon' };
const friend = { guestId: 'guest-b', nickname: 'Guest 202', avatar: 'spark' };

test('multiple tabs count as a single guest in each room and globally', () => {
  const presence = new MemoryPresence();
  presence.connect('a1', shiva);
  presence.connect('a2', shiva);
  presence.connect('b1', friend);
  assert.equal(presence.join('a1', 'hyderabad'), true);
  assert.equal(presence.join('a2', 'hyderabad'), false);
  assert.equal(presence.join('b1', 'hyderabad'), true);
  assert.deepEqual(presence.participants('hyderabad'), [shiva, friend]);
  assert.equal(presence.count(), 2);
  assert.deepEqual(presence.disconnect('a1'), []);
  assert.equal(presence.leave('a2', 'hyderabad'), true);
  assert.equal(presence.has('a2', 'hyderabad'), false);
  assert.deepEqual(presence.participants('hyderabad'), [friend]);
  assert.deepEqual(presence.disconnect('b1'), ['hyderabad']);
  assert.equal(presence.count(), 1);
});

test('reconnect rebuilds presence and profile updates reach each joined room', () => {
  const presence = new MemoryPresence();
  presence.connect('old', shiva);
  presence.join('old', 'hyderabad');
  presence.disconnect('old');
  presence.connect('new', shiva);
  presence.join('new', 'hyderabad');
  presence.join('new', 'pune');
  const updated = { ...shiva, nickname: 'New guest' };
  assert.deepEqual(presence.update(updated), ['hyderabad', 'pune']);
  assert.deepEqual(presence.participants('hyderabad'), [updated]);
  assert.deepEqual(presence.participants('pune'), [updated]);
});
