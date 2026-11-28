import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import mongoose from 'mongoose';
import supertest from 'supertest';
import { io as connect, type Socket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ClientEvents, Message, ServerEvents, Session } from '@junction/shared';
import { createApp } from '../apps/api/src/app.js';
import { publicGuest } from '../apps/api/src/auth.js';
import { seedCities } from '../apps/api/src/cities.js';
import { Messages, models } from '../apps/api/src/models.js';

const database = process.env.TEST_MONGODB_URI;
const prefix = '/api/v1';
const room = { roomId: 'hyderabad' };
const csrf = { Origin: 'http://localhost:5173', 'X-Junction-Request': '1' };
const bearer = (session: Session) => ({ Authorization: 'Bearer ' + session.accessToken, ...csrf });
type Client = Socket<ServerEvents, ClientEvents>;

describe.skipIf(!database)('real MongoDB REST and Socket.IO', () => {
  const moderators = new Set<string>();
  const { app, server, io } = createApp(moderators);
  const http = supertest(app);
  const sockets: Client[] = [];
  let url: string;
  const dbName = 'junction_test_' + randomUUID().replaceAll('-', '');

  beforeAll(async () => {
    await mongoose.connect(database!, { dbName, serverSelectionTimeoutMS: 5000 });
    await Promise.all(models.map(model => model.init()));
    await seedCities();
    await seedCities();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  }, 20_000);

  afterAll(async () => {
    for (const socket of sockets) socket.disconnect();
    if (server.listening) await io.close();
    if (mongoose.connection.readyState === 1 && mongoose.connection.name === dbName) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  async function socketFor(session: Session): Promise<Client> {
    const socket: Client = connect(url, { auth: { token: session.accessToken }, autoConnect: false, reconnection: false, timeout: 3000 });
    sockets.push(socket);
    const connected = new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('connect_error', reject);
    });
    socket.connect();
    await connected;
    return socket;
  }

  it('authorizes signaling by socket, room and peer, and revokes it on moderation and disconnect', async () => {
    const city = { roomId: 'delhi' };
    const actor = async (nickname: string, roomId: string) => {
      const session: Session = (await http.post(prefix + '/auth/guest').set(csrf).send({ nickname, avatar: 'moon' }).expect(201)).body;
      await http.post(prefix + '/junctions/' + roomId + '/join').set(bearer(session)).send({}).expect(200);
      const socket = await socketFor(session);
      expect(await socket.timeout(3000).emitWithAck('room:join', { roomId })).toMatchObject({ ok: true });
      const denied = await socket.timeout(3000).emitWithAck('webrtc:join', { roomId, directConsent: false });
      expect(denied).toMatchObject({ ok: false, error: { code: 'VOICE_CONSENT_REQUIRED' } });
      const input = { roomId, directConsent: true };
      const reservation = await socket.timeout(3000).emitWithAck('webrtc:join', input);
      if (!reservation.ok) throw Error(reservation.error.message);
      const { ownPeerId: peerId } = reservation.data;
      expect(await socket.timeout(3000).emitWithAck('webrtc:join', input)).toMatchObject({ ok: true, data: { ownPeerId: peerId } });
      expect(await socket.timeout(3000).emitWithAck('webrtc:ready', { peerId })).toMatchObject({ ok: true });
      return { session, socket, peerId };
    };
    const a = await actor('Voice Alpha', room.roomId);
    const b = await actor('Voice Bravo', room.roomId);
    const c = await actor('Voice Charlie', city.roomId);
    const send = (target: string) => ({ peerId: a.peerId, target, signalId: randomUUID(), signal: {
      type: 'candidate' as const, candidate: 'candidate:1 1 udp 1 unit.local 1234 typ host',
      sdpMid: '0', sdpMLineIndex: 0, usernameFragment: null,
    } });
    const received = new Promise(resolve => b.socket.once('webrtc:signal', resolve));
    const data = send(b.peerId);
    expect(await a.socket.timeout(3000).emitWithAck('webrtc:signal', data)).toMatchObject({ ok: true });
    expect(await received).toMatchObject({ from: a.peerId, to: b.peerId, signal: data.signal });
    expect(await b.socket.timeout(3000).emitWithAck('webrtc:signal', data)).toMatchObject({ ok: false });
    expect(await a.socket.timeout(3000).emitWithAck('webrtc:signal', send(c.peerId))).toMatchObject({ ok: false });
    await http.post(prefix + '/moderation/junctions/hyderabad/restrictions').set(bearer(a.session))
      .send({ guestId: b.session.guest.guestId, action: 'ban' }).expect(403);
    await http.post(prefix + '/junctions/hyderabad/reports').set(bearer(a.session))
      .send({ targetId: b.session.guest.guestId, reason: 'Integration test report' }).expect(201);
    moderators.add(a.session.guest.guestId);
    const revoked = new Promise(resolve => b.socket.once('webrtc:revoked', resolve));
    await http.post(prefix + '/moderation/junctions/hyderabad/restrictions').set(bearer(a.session))
      .send({ guestId: b.session.guest.guestId, action: 'ban' }).expect(200);
    expect(await revoked).toMatchObject({ peerId: b.peerId });
    expect(await a.socket.timeout(3000).emitWithAck('webrtc:signal', send(b.peerId))).toMatchObject({ ok: false });
    expect(await b.socket.timeout(3000).emitWithAck('webrtc:join', { ...room, directConsent: true }))
      .toMatchObject({ ok: false, error: { code: 'VOICE_RESTRICTED' } });
    const d = await actor('Voice Delta', room.roomId);
    const departed = new Promise(resolve => a.socket.once('webrtc:peers', resolve));
    d.socket.disconnect();
    expect(await departed).toMatchObject({ peers: [expect.objectContaining({ peerId: a.peerId })] });
    b.socket.disconnect();
    a.socket.disconnect();
    c.socket.disconnect();
  }, 15_000);

  it('seeds eight rooms, enforces membership and CSRF, rotates sessions, and synchronizes persisted chat', async () => {
    const listed = await http.get(prefix + '/junctions').expect(200);
    expect(listed.body.rooms).toHaveLength(8);
    await http.post(prefix + '/auth/guest').send({}).expect(403);
    await http.get(prefix + '/auth/session').expect(401);

    const agent = supertest.agent(app);
    const first = await agent.post(prefix + '/auth/guest').set(csrf).send({ nickname: 'First Guest', avatar: 'moon' }).expect(201);
    const rotated = await agent.post(prefix + '/auth/refresh').set(csrf).send({}).expect(200);
    expect(rotated.body.guest).toEqual(first.body.guest);
    expect(rotated.get('set-cookie')).not.toEqual(first.get('set-cookie'));
    await http.post(prefix + '/auth/refresh').set(csrf).set('Cookie', first.get('set-cookie')![0].split(';')[0]).send({}).expect(409);
    const a: Session = rotated.body;
    const b: Session = (await http.post(prefix + '/auth/guest').set(csrf).send({}).expect(201)).body;
    const left = await socketFor(a);
    const right = await socketFor(b);
    const tab = await socketFor(a);
    const draft = { ...room, clientMessageId: randomUUID(), content: 'Hello Hyderabad' };
    expect(await left.timeout(3000).emitWithAck('room:join', room)).toMatchObject({ ok: false, error: { code: 'ROOM_REQUIRED' } });
    await http.get(prefix + '/junctions/hyderabad/messages').set(bearer(a)).expect(403);
    await http.get(prefix + '/voice/config?roomId=hyderabad').set(bearer(a)).expect(403);
    await http.post(prefix + '/junctions/hyderabad/join').set(bearer(a)).send({}).expect(200);
    await http.post(prefix + '/junctions/hyderabad/join').set(bearer(b)).send({}).expect(200);
    expect(await left.timeout(3000).emitWithAck('room:join', room)).toMatchObject({ ok: true, data: [publicGuest(a.guest)] });
    expect(await tab.timeout(3000).emitWithAck('room:join', room)).toMatchObject({ ok: true, data: [publicGuest(a.guest)] });
    expect(await right.timeout(3000).emitWithAck('room:join', room)).toMatchObject({ ok: true, data: [publicGuest(a.guest), publicGuest(b.guest)] });
    const received = new Promise<Message>(resolve => right.once('message:new', resolve));
    const sent = await left.timeout(3000).emitWithAck('message:send', draft);
    if (!sent.ok) throw Error(sent.error.message);
    expect(await received).toEqual(sent.data);
    expect(await left.timeout(3000).emitWithAck('message:send', draft)).toEqual(sent);
    expect(await Messages.countDocuments({ clientMessageId: draft.clientMessageId })).toBe(1);
    const reply = await right.timeout(3000).emitWithAck('message:reply', { ...room, clientMessageId: randomUUID(), content: 'Hello back', replyTo: sent.data.id });
    expect(reply).toMatchObject({ ok: true, data: { replyTo: { id: sent.data.id } } });
    const reaction = { ...room, messageId: sent.data.id, emoji: '👍' as const };
    expect(await right.timeout(3000).emitWithAck('message:reaction', reaction)).toMatchObject({ ok: true, data: { reactions: { '👍': [b.guest.guestId] } } });
    expect(await right.timeout(3000).emitWithAck('message:reaction', reaction)).toMatchObject({ ok: true, data: { reactions: {} } });
    const history = await http.get(prefix + '/junctions/hyderabad/messages').set(bearer(b)).expect(200);
    expect(history.body.messages).toHaveLength(2);
    tab.disconnect();
    const replacement = await socketFor(a);
    expect(await replacement.timeout(3000).emitWithAck('room:join', room)).toMatchObject({ ok: true, data: [publicGuest(a.guest), publicGuest(b.guest)] });
    await http.post(prefix + '/junctions/hyderabad/leave').set(bearer(a)).send({}).expect(200);
    expect(await left.timeout(3000).emitWithAck('message:send', draft)).toMatchObject({ ok: false });
    await http.post(prefix + '/junctions/hyderabad/join').set(bearer(a)).send({}).expect(200);
    expect(await left.timeout(3000).emitWithAck('room:join', room)).toMatchObject({ ok: true, data: [publicGuest(b.guest), publicGuest(a.guest)] });
    await agent.post(prefix + '/auth/logout').set(csrf).send({}).expect(200);
    await http.get(prefix + '/auth/session').set(bearer(a)).expect(401);
  }, 25_000);

  it('restricts profiles, sends private friend updates, and enforces guest blocks', async () => {
    const create = async () => (await http.post(prefix + '/auth/guest').set(csrf).send({}).expect(201)).body as Session;
    const alice = await create();
    const bob = await create();
    const request = prefix + '/friends/requests';
    const target = prefix + '/users/' + bob.guest.guestId;
    const body = { recipientId: bob.guest.guestId };
    await http.get(target + '/profile').set(bearer(alice)).expect(404);
    for (const guest of [alice, bob]) {
      await http.post(prefix + '/junctions/hyderabad/join').set(bearer(guest)).send({}).expect(200);
    }
    const aSocket = await socketFor(alice);
    const bSocket = await socketFor(bob);
    expect((await aSocket.timeout(3000).emitWithAck('room:join', room)).ok).toBe(true);
    expect((await bSocket.timeout(3000).emitWithAck('room:join', room)).ok).toBe(true);
    await http.patch(prefix + '/auth/profile').set(bearer(bob))
      .send({ nickname: bob.guest.nickname, avatar: bob.guest.avatar, sharePresence: true }).expect(200);
    await http.get(target + '/profile').set(bearer(alice)).expect(200);
    await http.post(request).set(bearer(alice)).send({ recipientId: alice.guest.guestId }).expect(400);
    const update = new Promise<void>(resolve => bSocket.once('social:updated', resolve));
    const sent = await http.post(request).set(bearer(alice)).send(body).expect(200);
    await update;
    const route = request + '/' + sent.body.friendship.id;
    expect((await http.post(request).set(bearer(alice)).send(body).expect(200)).body.friendship).toEqual(sent.body.friendship);
    await http.post(route + '/accept').set(bearer(alice)).send({}).expect(403);
    await http.post(route + '/accept').set(bearer(bob)).send({}).expect(200);
    const friends = await http.get(prefix + '/friends').set(bearer(alice)).expect(200);
    expect(friends.body.people).toMatchObject([{ guestId: bob.guest.guestId, online: true, friendship: { status: 'accepted' } }]);
    await http.post(target + '/block').set(bearer(alice)).send({}).expect(200);
    expect((await http.get(prefix + '/friends').set(bearer(alice)).expect(200)).body.people).toEqual([]);
    await http.post(request).set(bearer(bob)).send({ recipientId: alice.guest.guestId }).expect(403);
    await http.get(prefix + '/users/' + alice.guest.guestId + '/profile').set(bearer(bob)).expect(404);
  }, 25_000);
});
