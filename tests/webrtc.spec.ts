import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { quickReactionInput, voiceSignal, type Guest } from '@junction/shared';
import { createVoice } from '../apps/api/src/voice.js';
import { createMatching } from '../apps/api/src/matching.js';
import { iceUrls, requireVoice } from '../apps/api/src/ice.js';

const guest = (nickname: string): Guest => ({ guestId: randomUUID(), nickname, avatar: 'moon' });
const signal = (peerId: string, target: string) => ({
  peerId, target, signalId: randomUUID(), signal: {
    type: 'candidate' as const, candidate: 'candidate:1 1 udp 1 example.local 1234 typ host',
    sdpMid: '0', sdpMLineIndex: 0, usernameFragment: null,
  },
});
function setup(peers = 4, spaces = 2, total = 8) {
  const snapshot = vi.fn();
  const revoked = vi.fn();
  const reaction = vi.fn();
  const rosterChanged = vi.fn();
  const voice = createVoice({ peers, spaces, total, timeoutMs: 3000 }, { snapshot, revoked, reaction, rosterChanged });
  const reserve = (id: string, roomId = 'hyderabad', person = guest(id)) => voice.join(id, roomId, person, () => false);
  const ready = (id: string, roomId?: string, person?: Guest) => voice.ready(id, reserve(id, roomId, person).ownPeerId);
  return { voice, reserve, ready, snapshot, revoked, reaction, rosterChanged };
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

it('allocates the fifth peer to another space and counts only confirmed memberships', () => {
  const { voice, ready, reserve } = setup();
  for (let i = 0; i < 4; i++) expect(ready(String(i)).space).toBe(1);
  const reservation = reserve('five');
  expect(reservation.space).toBe(2);
  expect(voice.count('hyderabad')).toBe(4);
  expect(voice.ready('five', reservation.ownPeerId).peers).toHaveLength(1);
});

it('reports shared voice participants across spaces without including private matches or unconfirmed slots', () => {
  const { voice, ready, reserve, rosterChanged } = setup(1);
  const first = guest('First');
  const second = guest('Second');
  ready('one', 'hyderabad', first);
  const pending = reserve('two', 'hyderabad', second);
  const privatePeer = voice.join('match', 'hyderabad', guest('Match'), () => false, 'match-id');
  voice.ready('match', privatePeer.ownPeerId);
  expect(voice.participants('hyderabad')).toEqual([first.guestId]);
  expect(rosterChanged).toHaveBeenCalledTimes(1);
  voice.ready('two', pending.ownPeerId);
  expect(voice.participants('hyderabad')).toEqual([first.guestId, second.guestId]);
  voice.remove('one');
  expect(voice.participants('hyderabad')).toEqual([second.guestId]);
  expect(rosterChanged.mock.calls).toEqual([['hyderabad'], ['hyderabad'], ['hyderabad']]);
});

it('enforces both capacity ceilings and one voice session per guest, including duplicate joins', () => {
  const { voice, ready, reserve } = setup(2, 1, 2);
  const person = guest('First');
  const first = ready('one', 'hyderabad', person);
  expect(reserve('one', 'hyderabad', person).ownPeerId).toBe(first.ownPeerId);
  expect(() => reserve('new-tab', 'delhi', person)).toThrow(/another tab/);
  const second = reserve('two');
  expect(() => reserve('three')).toThrow(/full/);
  expect(() => reserve('four', 'delhi')).toThrow(/full/);
  voice.remove('two');
  expect(reserve('three').ownPeerId).not.toBe(second.ownPeerId);
});

it('expires an unconfirmed slot and sends a revocation', () => {
  vi.useFakeTimers();
  const { voice, reserve, revoked } = setup(2, 1, 2);
  const first = reserve('one');
  vi.advanceTimersByTime(3000);
  expect(revoked).toHaveBeenCalledWith('one', expect.objectContaining({ peerId: first.ownPeerId }));
  expect(() => voice.ready('one', first.ownPeerId)).toThrow();
});

it('delivers quick reactions only to ready peers in the same authorized voice space', () => {
  vi.useFakeTimers();
  const { voice, ready, reserve, reaction } = setup(2, 2, 8);
  const sender = guest('Sender');
  const receiver = guest('Receiver');
  const own = ready('sender', 'hyderabad', sender);
  ready('receiver', 'hyderabad', receiver);
  ready('other-space');
  ready('other-room', 'delhi');
  const pending = reserve('pending', 'delhi');
  const input = { peerId: own.ownPeerId, emoji: '👏' as const, eventId: randomUUID() };
  expect(quickReactionInput.safeParse({ ...input, emoji: 'x' }).success).toBe(false);
  expect(quickReactionInput.safeParse({ ...input, senderId: receiver.guestId }).success).toBe(false);
  expect(() => voice.react('receiver', input)).toThrow();
  expect(() => voice.react('pending', { ...input, peerId: pending.ownPeerId })).toThrow();
  voice.react('sender', input);
  expect(reaction.mock.calls.map(([socket]) => socket)).toEqual(['sender', 'receiver']);
  expect(reaction).toHaveBeenCalledWith('receiver', expect.objectContaining({ peerId: own.ownPeerId, emoji: '👏' }));
  voice.react('sender', input);
  expect(reaction).toHaveBeenCalledTimes(2);
  expect(() => voice.react('sender', { ...input, eventId: randomUUID() })).toThrow(/moment/);
  voice.block(sender.guestId, receiver.guestId);
  reaction.mockClear();
  for (let i = 0; i < 4; i++) {
    vi.advanceTimersByTime(1000);
    voice.react('sender', { ...input, eventId: randomUUID() });
  }
  expect(reaction.mock.calls.map(([socket]) => socket)).toEqual(Array(4).fill('sender'));
  vi.advanceTimersByTime(1000);
  voice.remove('sender');
  const rejoined = ready('new-socket', 'hyderabad', sender);
  expect(() => voice.react('new-socket', { ...input, peerId: rejoined.ownPeerId, eventId: randomUUID() })).toThrow(/moment/);
});

it('targets signals only once and rejects cross-room, unready and spoofed peers', () => {
  const { voice, ready, reserve } = setup();
  const first = ready('one');
  const second = ready('two');
  const third = ready('three', 'delhi');
  const pending = reserve('pending');
  const input = signal(first.ownPeerId, second.ownPeerId);
  expect(voice.signal('one', input)).toMatchObject({ socketId: 'two', event: { from: first.ownPeerId, to: second.ownPeerId } });
  expect(voice.signal('one', input)).toBeUndefined();
  const restart = { ...input, signalId: randomUUID(), signal: { type: 'restart' as const } };
  expect(voiceSignal.safeParse(restart).success).toBe(true);
  expect(voice.signal('one', restart)).toMatchObject({ socketId: 'two', event: { signal: { type: 'restart' } } });
  expect(() => voice.signal('one', { ...restart, target: third.ownPeerId })).toThrow();
  expect(() => voice.signal('two', input)).toThrow();
  expect(() => voice.signal('one', signal(first.ownPeerId, third.ownPeerId))).toThrow();
  expect(() => voice.signal('one', signal(first.ownPeerId, pending.ownPeerId))).toThrow();
  expect(voiceSignal.safeParse({ ...input, senderId: first.ownPeerId }).success).toBe(false);
  expect(voiceSignal.safeParse({ ...input, signal: { type: 'offer', sdp: 'a'.repeat(12001) } }).success).toBe(false);
});

it('synchronizes hands and removes signaling access after a block or moderator revocation', () => {
  const { voice, ready, snapshot, revoked } = setup();
  const a = guest('First');
  const b = guest('Second');
  const first = ready('one', 'hyderabad', a);
  const second = ready('two', 'hyderabad', b);
  voice.update('one', first.ownPeerId, { hand: true });
  expect(snapshot).toHaveBeenLastCalledWith('two', expect.objectContaining({
    peers: expect.arrayContaining([expect.objectContaining({ guestId: a.guestId, hand: true })]),
  }));
  voice.block(a.guestId, b.guestId);
  expect(snapshot).toHaveBeenLastCalledWith('two', expect.objectContaining({ peers: [expect.objectContaining({ guestId: b.guestId })] }));
  expect(() => voice.signal('one', signal(first.ownPeerId, second.ownPeerId))).toThrow();
  voice.revoke(a.guestId, 'hyderabad', 'Removed');
  expect(revoked).toHaveBeenLastCalledWith('one', { peerId: first.ownPeerId, message: 'Removed' });
  expect(() => voice.update('one', first.ownPeerId, { hand: false })).toThrow();
});

it('validates ICE URL schemes and requires direct privacy consent', () => {
  expect(() => requireVoice(false)).toThrow(/privacy notice/);
  expect(() => requireVoice(true)).not.toThrow();
  expect(iceUrls('stun:example.org:3478, stuns:[::1]:5349', 'stun')).toEqual(['stun:example.org:3478', 'stuns:[::1]:5349']);
  expect(iceUrls('turns:example.org:5349?transport=tcp', 'turn')).toEqual(['turns:example.org:5349?transport=tcp']);
  expect(() => iceUrls('https://example.org', 'turn')).toThrow();
  expect(() => iceUrls('turn:secret@example.org', 'turn')).toThrow();
});

it('fails closed for a missing relay and only returns short-lived credentials for a configured relay', async () => {
  vi.stubEnv('WEBRTC_ICE_MODE', 'relay');
  vi.stubEnv('WEBRTC_STUN_URLS', 'stun:stun.example.net');
  vi.stubEnv('WEBRTC_TURN_URLS', '');
  vi.stubEnv('WEBRTC_TURN_SECRET', '');
  vi.resetModules();
  const disabled = await import('../apps/api/src/ice.js');
  expect(() => disabled.requireVoice(true)).toThrow(/unavailable/);
  expect(disabled.iceSettings('test')).toMatchObject({ mode: 'disabled', iceServers: [] });
  const secret = 'a-unit-test-turn-shared-secret-only';
  vi.stubEnv('WEBRTC_TURN_URLS', 'turns:turn.example.net:5349?transport=tcp');
  vi.stubEnv('WEBRTC_TURN_SECRET', secret);
  vi.resetModules();
  const enabled = await import('../apps/api/src/ice.js');
  const id = randomUUID();
  const settings = enabled.iceSettings(id);
  expect(settings.mode).toBe('relay');
  expect(settings.iceServers).toHaveLength(1);
  const [server] = settings.iceServers;
  expect(server.urls).toEqual(['turns:turn.example.net:5349?transport=tcp']);
  expect(server.username?.split(':')[1]).toBe(id);
  expect(server.credential?.length).toBeGreaterThan(20);
  expect(JSON.stringify(settings)).not.toContain(secret);
});

it('requires mutual acceptance, excludes blocked guests, and closes private voice on cancellation', () => {
  const sent = vi.fn();
  const end = vi.fn();
  const matching = createMatching(sent, end);
  const a = { socketId: 'one', guest: guest('A'), roomId: 'hyderabad' };
  const b = { socketId: 'two', guest: guest('B'), roomId: 'delhi' };
  matching.queue(a, new Set());
  matching.queue(b, new Set([a.guest.guestId]));
  expect(sent.mock.calls.map(([, state]) => state.status)).toEqual(['waiting', 'waiting']);
  matching.cancel(b.guest.guestId);
  matching.queue(b, new Set());
  const { id } = sent.mock.lastCall![1];
  expect(() => matching.authorize(a, id, new Set())).toThrow();
  matching.accept(a.socketId, a.guest.guestId, id, new Set());
  expect(() => matching.authorize(a, id, new Set())).toThrow();
  matching.accept(b.socketId, b.guest.guestId, id, new Set());
  expect(() => matching.authorize(a, id, new Set())).not.toThrow();
  expect(() => matching.authorize(b, id, new Set([a.guest.guestId]))).toThrow();
  matching.cancel(a.guest.guestId, a.socketId);
  expect(end.mock.calls).toEqual([['one', id], ['two', id]]);
});
