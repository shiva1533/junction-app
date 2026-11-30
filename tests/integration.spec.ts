import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import supertest from 'supertest';
import { io as connect, type Socket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ClientEvents, Message, ServerEvents, Session } from '@junction/shared';
import { createApp } from '../apps/api/src/app.js';
import { publicGuest } from '../apps/api/src/auth.js';
import { seedCities } from '../apps/api/src/cities.js';
import { config } from '../apps/api/src/config.js';
import { Guests, Junctions, Messages, Sessions, VoiceReports, models } from '../apps/api/src/models.js';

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
      const input = { roomId, directConsent: true, screenCapable: true };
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
    const catalog = await http.get(prefix + '/junctions').expect(200);
    const preview = catalog.body.rooms.find((entry: { slug: string }) => entry.slug === room.roomId);
    expect(preview).toMatchObject({ online: 2, voice: 2, onlineAvatars: ['moon', 'moon'] });
    const screen = await a.socket.timeout(3000).emitWithAck('screen:request', { peerId: a.peerId });
    if (!screen.ok) throw Error(screen.error.message);
    expect(await b.socket.timeout(3000).emitWithAck('screen:request', { peerId: b.peerId })).toMatchObject({ ok: false, error: { code: 'SCREEN_BUSY' } });
    expect(await c.socket.timeout(3000).emitWithAck('screen:started', { peerId: a.peerId, shareId: screen.data.shareId, audio: false })).toMatchObject({ ok: false });
    const visible = new Promise<Parameters<ServerEvents['webrtc:peers']>[0]>(resolve => b.socket.once('webrtc:peers', resolve));
    expect(await a.socket.timeout(3000).emitWithAck('screen:started', { peerId: a.peerId, shareId: screen.data.shareId, audio: false })).toMatchObject({ ok: true });
    expect((await visible).screen).toMatchObject({ peerId: a.peerId, audio: false });
    expect(await a.socket.timeout(3000).emitWithAck('screen:stopped', { peerId: a.peerId, shareId: screen.data.shareId })).toMatchObject({ ok: true });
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
    const roster = new Promise<Parameters<ServerEvents['room:participants']>[0]>(resolve => a.socket.once('room:participants', resolve));
    d.socket.disconnect();
    expect(await departed).toMatchObject({ peers: [expect.objectContaining({ peerId: a.peerId })] });
    expect(await roster).toMatchObject({ roomId: room.roomId, voiceGuestIds: [a.session.guest.guestId] });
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
    const staleCookie = first.get('set-cookie')![0].split(';')[0];
    await http.post(prefix + '/auth/refresh').set(csrf).set('Cookie', staleCookie).send({}).expect(409)
      .expect(response => expect(response.get('set-cookie')).toBeUndefined());
    await Sessions.updateOne({ guestId: first.body.guest.guestId }, { $set: { lastUsedAt: new Date(Date.now() - 10_000) } });
    await http.post(prefix + '/auth/refresh').set(csrf).set('Cookie', staleCookie).send({}).expect(401)
      .expect(response => expect(response.get('set-cookie')?.[0]).toMatch(/^junction_refresh=;/));
    await agent.post(prefix + '/auth/refresh').set(csrf).send({}).expect(200);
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

  it('upgrades a guest in place, logs in on another device, and rotates credentials on recovery', async () => {
    const browser = supertest.agent(app);
    const guest: Session = (await browser.post(prefix + '/auth/guest').set(csrf).send({ nickname: 'Existing Guest', avatar: 'moon' }).expect(201)).body;
    await browser.patch(prefix + '/auth/profile').set(bearer(guest))
      .send({ nickname: 'Existing Guest', avatar: 'moon', bio: 'Existing bio', favoriteRooms: ['hyderabad'] }).expect(200);
    const creds = { username: 'upgrade_case', password: 'a secure initial password' };
    const upgraded = (await browser.post(prefix + '/auth/register').set(bearer(guest)).send({ ...creds, confirm: creds.password }).expect(201)).body;
    expect(upgraded).toMatchObject({ guest: { guestId: guest.guest.guestId, nickname: 'Existing Guest', username: creds.username,
      bio: 'Existing bio', favoriteRooms: ['hyderabad'] }, recoveryCode: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) });
    await http.get(prefix + '/auth/session').set(bearer(guest)).expect(401);
    const row = await Guests.findOne({ guestId: guest.guest.guestId }).select('+passwordHash +recoveryHash').lean();
    expect(row).toMatchObject({ passwordHash: expect.stringMatching(/^argon2id-v1:/), recoveryHash: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(row?.expiresAt).toBeUndefined();
    const second = supertest.agent(app);
    await second.post(prefix + '/auth/login').set(csrf).send({ ...creds, password: 'wrong password' }).expect(401);
    const signedIn = (await second.post(prefix + '/auth/login').set(csrf).send(creds).expect(200)).body;
    expect(signedIn.guest.guestId).toBe(guest.guest.guestId);
    const recovered = (await second.post(prefix + '/auth/recover').set(csrf)
      .send({ username: creds.username, recoveryCode: upgraded.recoveryCode, password: 'a new secure password' }).expect(200)).body;
    expect(recovered.recoveryCode).not.toBe(upgraded.recoveryCode);
    await http.get(prefix + '/auth/session').set(bearer(signedIn)).expect(401);
    await http.post(prefix + '/auth/recover').set(csrf)
      .send({ username: creds.username, recoveryCode: upgraded.recoveryCode, password: 'another secure password' }).expect(401);
  }, 25_000);

  it('keeps active chat, edits and deletes messages, and purges old generations without deleting evidence', async () => {
    const roomId = 'pune';
    const a = (await http.post(prefix + '/auth/guest').set(csrf).send({ nickname: 'Writer', avatar: 'moon' }).expect(201)).body as Session;
    const b = (await http.post(prefix + '/auth/guest').set(csrf).send({ nickname: 'Reader', avatar: 'moon' }).expect(201)).body as Session;
    const enter = async (session: Session, socket?: Client) => {
      await http.post(prefix + '/junctions/' + roomId + '/join').set(bearer(session)).send({}).expect(200);
      const client = socket ?? await socketFor(session);
      expect(await client.timeout(3000).emitWithAck('room:join', { roomId })).toMatchObject({ ok: true });
      return client;
    };
    const first = await enter(a);
    const second = await enter(b);
    const meta = { roomId, clientMessageId: randomUUID(), content: 'Original test message' };
    const result = await first.timeout(3000).emitWithAck('message:send', meta);
    if (!result.ok) throw Error(result.error.message);
    const message = result.data;
    const reaction = { roomId, messageId: message.id, emoji: '❤️' as const };
    expect(await second.timeout(3000).emitWithAck('message:reaction', reaction)).toMatchObject({ ok: true, data: { reactions: { '❤️': [b.guest.guestId] } } });
    expect(await second.timeout(3000).emitWithAck('message:reaction', { ...reaction, emoji: '😂' }))
      .toMatchObject({ ok: true, data: { reactions: { '😂': [b.guest.guestId] } } });
    expect((await Messages.findById(message.id).lean())?.reactions).toHaveLength(1);
    const edited = new Promise<Message>(resolve => second.once('message:updated', resolve));
    await http.patch(prefix + '/messages/' + message.id).set(bearer(a)).send({ roomId, content: 'Edited message' }).expect(200);
    expect(await edited).toMatchObject({ content: 'Edited message', editedAt: expect.any(String) });
    await http.post(prefix + '/junctions/' + roomId + '/reports').set(bearer(b))
      .send({ targetId: a.guest.guestId, messageId: message.id, reason: 'Evidence retention test' }).expect(201);
    await http.delete(prefix + '/messages/' + message.id + '?roomId=' + roomId).set(bearer(b)).expect(403);
    await http.delete(prefix + '/messages/' + message.id + '?roomId=' + roomId).set(bearer(a)).expect(200);
    const { retention } = createApp();
    expect((await Messages.findById(message.id).lean())?.isDeleted).toBe(true);
    await Promise.all([a, b].map(session => http.post(prefix + '/junctions/' + roomId + '/leave').set(bearer(session)).send({}).expect(200)));
    await enter(a, first);
    expect(await Messages.exists({ _id: message.id })).toBeTruthy();
    await http.post(prefix + '/junctions/' + roomId + '/leave').set(bearer(a)).send({}).expect(200);
    await Junctions.updateOne({ slug: roomId }, { $set: { chatEmptyAt: new Date(Date.now() - 2 * 86400_000) } });
    await retention.sweep(); // A fresh application instance reconciles the persisted empty timestamp.
    expect(await Messages.exists({ _id: message.id })).toBeNull();
    expect(await VoiceReports.exists({ messageId: message.id, evidence: 'Edited message' })).toBeTruthy();
    await enter(a, first);
    const newMessage = await first.timeout(3000).emitWithAck('message:send', { ...meta, clientMessageId: randomUUID() });
    expect(newMessage).toMatchObject({ ok: true, data: { generation: (message.generation ?? 0) + 1 } });
    first.disconnect();
    second.disconnect();
  }, 25_000);

  it('admits public rooms atomically, validates invite and password separately, and scopes room management to owners', async () => {
    const users = await Promise.all(Array.from({ length: 6 }, (_, i) => http.post(prefix + '/auth/guest').set(csrf)
      .send({ nickname: 'Room Guest ' + i, avatar: 'moon' }).expect(201).then(result => result.body as Session)));
    const [owner, invited, outsider] = users;
    const draft = { name: 'Evening Chai', city: 'hyderabad', description: 'A test room', visibility: 'public', capacity: 4,
      category: 'General Talk', language: 'English', theme: 'Moss' };
    const create = (settings: object) => http.post(prefix + '/custom-rooms').set(bearer(owner)).send(settings).expect(201);
    const publicId: string = (await create(draft)).body.roomId;
    const privateId: string = (await create({ ...draft, visibility: 'private', password: 'a private passphrase' })).body.roomId;
    const listing = (await http.get(prefix + '/junctions').expect(200)).body.rooms as { slug: string }[];
    expect(listing.some(item => item.slug === publicId)).toBe(true);
    expect(listing.some(item => item.slug === privateId)).toBe(false);
    const afterPage = (await http.get(prefix + '/junctions').query({ after: publicId }).expect(200)).body;
    expect(afterPage.rooms.every((item: { slug: string }) => item.slug > publicId)).toBe(true);
    await http.get(prefix + '/junctions').query({ after: { bad: 'cursor' } }).expect(400);
    await Junctions.updateOne({ slug: publicId }, { $addToSet: { moderatorIds: invited.guest.guestId } });
    const moderated = await http.get(prefix + '/custom-rooms/mine').set(bearer(invited)).expect(200);
    expect(moderated.body).toEqual([expect.objectContaining({ slug: publicId, owner: false, capacity: 4, online: 0 })]);
    await http.get(prefix + '/junctions/' + privateId).expect(404);
    await http.get(prefix + '/junctions/' + privateId + '/messages').set(bearer(outsider)).expect(404);
    const unknown = await socketFor(outsider);
    expect(await unknown.timeout(3000).emitWithAck('room:join', { roomId: privateId })).toMatchObject({ ok: false });
    const invite = (await http.post(prefix + '/custom-rooms/' + privateId + '/invite').set(bearer(owner)).send({ bypass: false }).expect(200)).body.token;
    const enter = (id: string, session: Session, body = {}) => http.post(prefix + '/junctions/' + id + '/join').set(bearer(session)).send(body);
    await http.post(prefix + '/custom-rooms/' + privateId + '/verify').set(bearer(invited))
      .send({ invite, password: 'a private passphrase' }).expect(200);
    await http.get(prefix + '/junctions/' + privateId).set(bearer(invited)).expect(404);
    await enter(privateId, invited, { invite, password: 'incorrect' }).expect(403);
    await enter(privateId, invited, { invite, password: 'a private passphrase' }).expect(200);
    await http.delete(prefix + '/custom-rooms/' + privateId + '/invite').set(bearer(owner)).expect(200);
    await enter(privateId, outsider, { invite, password: 'a private passphrase' }).expect(404);
    await http.patch(prefix + '/custom-rooms/' + publicId).set(bearer(outsider)).send({ name: 'Bad update' }).expect(404);
    await http.patch(prefix + '/custom-rooms/' + publicId).set(bearer(owner)).send({ name: 'Evening Talks' }).expect(200);
    await enter(publicId, owner).expect(200);
    const joins = await Promise.all(users.slice(1).map(session => enter(publicId, session).then(result => result.status)));
    expect(joins.sort()).toEqual([200, 200, 200, 409, 409]);
    const random = await http.get(prefix + '/junctions/random').query({ exclude: 'hyderabad' }).set(bearer(outsider)).expect(200);
    expect([privateId, publicId, 'hyderabad']).not.toContain(random.body.slug);
    const ownerSocket = await socketFor(owner);
    expect(await ownerSocket.timeout(3000).emitWithAck('room:join', { roomId: publicId })).toMatchObject({ ok: true });
    await http.delete(prefix + '/custom-rooms/' + publicId).set(bearer(owner)).expect(200);
    await http.get(prefix + '/junctions/' + publicId).expect(404);
    ownerSocket.disconnect();
    unknown.disconnect();
  }, 25_000);

  it('delivers direct messages, tracks read receipts, authorizes calls and revokes private access on blocking', async () => {
    const users = await Promise.all(Array.from({ length: 3 }, (_, i) => http.post(prefix + '/auth/guest').set(csrf)
      .send({ nickname: 'Chat User ' + i, avatar: 'moon' }).expect(201).then(result => result.body as Session)));
    const [alice, bob, outsider] = users;
    const [a, b, c] = await Promise.all(users.map(socketFor));
    for (const [client, session] of [[a, alice], [b, bob]] as const) {
      await http.post(prefix + '/junctions/vizag/join').set(bearer(session)).send({}).expect(200);
      expect(await client.timeout(3000).emitWithAck('room:join', { roomId: 'vizag' })).toMatchObject({ ok: true });
    }
    const requested = await http.post(prefix + '/friends/requests').set(bearer(alice)).send({ recipientId: bob.guest.guestId }).expect(200);
    await http.post(prefix + '/friends/requests/' + requested.body.friendship.id + '/accept').set(bearer(bob)).send({}).expect(200);
    const direct = (await http.post(prefix + '/conversations').set(bearer(alice)).send({ kind: 'direct', guestId: bob.guest.guestId }).expect(200)).body.roomId as string;
    expect((await http.post(prefix + '/conversations').set(bearer(bob)).send({ kind: 'direct', guestId: alice.guest.guestId }).expect(200)).body.roomId).toBe(direct);
    const group = (await http.post(prefix + '/conversations').set(bearer(alice))
      .send({ kind: 'group', name: 'Coffee Group', avatar: 'moon', members: [bob.guest.guestId] }).expect(201)).body.roomId as string;
    await http.patch(prefix + '/conversations/' + group + '/members').set(bearer(bob))
      .send({ action: 'add', guestId: outsider.guest.guestId }).expect(403);
    await http.get(prefix + '/junctions/' + direct + '/messages').set(bearer(outsider)).expect(404);
    expect(await c.timeout(3000).emitWithAck('room:join', { roomId: direct })).toMatchObject({ ok: false });
    for (const socket of [a, b]) expect(await socket.timeout(3000).emitWithAck('room:join', { roomId: direct })).toMatchObject({ ok: true });
    const delivered = new Promise<Message>(resolve => b.once('message:new', resolve));
    const notified = new Promise<Parameters<ServerEvents['notification:message']>[0]>(resolve => b.once('notification:message', resolve));
    const sent = await a.timeout(3000).emitWithAck('message:send', { roomId: direct, clientMessageId: randomUUID(), content: 'Private hello' });
    if (!sent.ok) throw Error(sent.error.message);
    expect(await delivered).toMatchObject({ content: 'Private hello' });
    expect(await notified).toMatchObject({
      id: sent.data.id, roomId: direct, kind: 'privateMessages', createdAt: sent.data.createdAt,
      sender: { guestId: alice.guest.guestId }, preview: 'Private hello',
    });
    const inbox = await http.get(prefix + '/conversations').set(bearer(bob)).expect(200);
    expect(inbox.body).toEqual(expect.arrayContaining([expect.objectContaining({ id: direct, unread: 1 })]));
    await http.post(prefix + '/conversations/' + direct + '/read').set(bearer(bob)).send({ messageId: sent.data.id }).expect(200);
    const after = await http.get(prefix + '/conversations').set(bearer(alice)).expect(200);
    expect(after.body).toEqual(expect.arrayContaining([expect.objectContaining({ id: direct, peerRead: sent.data.id })]));
    expect(await a.timeout(3000).emitWithAck('webrtc:join', { roomId: direct, directConsent: true })).toMatchObject({ ok: false });
    const ringing = new Promise<Parameters<ServerEvents['match:state']>[0]>(resolve => b.once('match:state', resolve));
    expect(await a.timeout(3000).emitWithAck('call:offer', { roomId: direct, directConsent: true })).toMatchObject({ ok: true });
    const offered = await ringing;
    if (offered.status !== 'offered') throw Error('Call was not offered.');
    expect(await b.timeout(3000).emitWithAck('match:accept', { id: offered.id, directConsent: true })).toMatchObject({ ok: true });
    expect(await a.timeout(3000).emitWithAck('webrtc:join', { roomId: direct, directConsent: true, matchId: offered.id })).toMatchObject({ ok: true });
    const groupNotifications = prefix + '/conversations/' + group + '/notifications';
    await http.patch(groupNotifications).set(bearer(outsider)).send({ muted: true }).expect(404);
    expect((await http.patch(groupNotifications).set(bearer(bob)).send({ muted: true }).expect(200)).body).toEqual({ muted: true });
    expect((await http.get(prefix + '/conversations').set(bearer(bob)).expect(200)).body)
      .toEqual(expect.arrayContaining([expect.objectContaining({ id: group, muted: true })]));
    await http.patch(groupNotifications).set(bearer(bob)).send({ muted: false }).expect(200);
    await http.patch(prefix + '/account/notifications').set(bearer(bob)).send({ messagePreviews: false }).expect(200);
    expect(await a.timeout(3000).emitWithAck('room:join', { roomId: group })).toMatchObject({ ok: true });
    const groupNotice = new Promise<Parameters<ServerEvents['notification:message']>[0]>(resolve => b.once('notification:message', resolve));
    expect(await a.timeout(3000).emitWithAck('message:send', {
      roomId: group, clientMessageId: randomUUID(), content: 'Keep this preview private',
    })).toMatchObject({ ok: true });
    const notice = await groupNotice;
    expect(notice).toMatchObject({ roomId: group, kind: 'groupMessages', groupName: 'Coffee Group' });
    expect(notice).not.toHaveProperty('preview');
    await http.patch(prefix + '/conversations/' + group + '/members').set(bearer(alice))
      .send({ action: 'remove', guestId: bob.guest.guestId }).expect(200);
    await http.get(prefix + '/junctions/' + group + '/messages').set(bearer(bob)).expect(404);
    await http.patch(prefix + '/conversations/' + group + '/members').set(bearer(alice)).send({ action: 'leave' }).expect(200);
    expect(await Junctions.exists({ slug: group, isActive: true })).toBeNull();
    await http.post(prefix + '/users/' + bob.guest.guestId + '/block').set(bearer(alice)).send({}).expect(200);
    await http.get(prefix + '/junctions/' + direct + '/messages').set(bearer(bob)).expect(404);
    expect(await Messages.exists({ _id: sent.data.id })).toBeTruthy();
    for (const socket of [a, b, c]) socket.disconnect();
  }, 25_000);

  it('renews the same socket session past its initial token expiry and rejects a different session', async () => {
    const agent = supertest.agent(app);
    const session: Session = (await agent.post(prefix + '/auth/guest').set(csrf)
      .send({ nickname: 'Renewal', avatar: 'moon' }).expect(201)).body;
    const { sid, iat, exp } = jwt.decode(session.accessToken) as { sid: string; iat: number; exp: number };
    expect(exp - iat).toBe(7200);
    expect(session.expiresAt).toBe(exp * 1000);
    const sign = (sessionId: string, expiresAt: number) => jwt.sign({ sid: sessionId, exp: expiresAt }, config.JWT_SECRET,
      { algorithm: 'HS256', subject: session.guest.guestId, issuer: 'junction', audience: 'junction-web' });
    const expiry = Math.floor(Date.now() / 1000) + 4;
    await http.post(prefix + '/junctions/hyderabad/join').set(bearer(session)).send({}).expect(200);
    const socket = await socketFor({ ...session, accessToken: sign(sid, expiry) });
    const socketId = socket.id;
    try {
      expect(await socket.timeout(3000).emitWithAck('room:join', room)).toMatchObject({ ok: true });
      const reservation = await socket.timeout(3000).emitWithAck('webrtc:join', { ...room, directConsent: true });
      if (!reservation.ok) throw Error(reservation.error.message);
      const peerId = reservation.data.ownPeerId;
      expect(await socket.timeout(3000).emitWithAck('webrtc:ready', { peerId })).toMatchObject({ ok: true });
      const other: Session = (await http.post(prefix + '/auth/guest').set(csrf)
        .send({ nickname: 'Other session', avatar: 'moon' }).expect(201)).body;
      expect(await socket.timeout(3000).emitWithAck('session:renew', { token: other.accessToken }))
        .toMatchObject({ ok: false, error: { code: 'SESSION_MISMATCH' } });
      const refreshed: Session = (await agent.post(prefix + '/auth/refresh').set(csrf).send({}).expect(200)).body;
      const refreshedClaims = jwt.decode(refreshed.accessToken) as { iat: number; exp: number };
      expect(refreshedClaims.exp - refreshedClaims.iat).toBe(7200);
      expect(await socket.timeout(3000).emitWithAck('session:renew', { token: refreshed.accessToken }))
        .toMatchObject({ ok: true });
      async function joinVoice(guest: Session) {
        await http.post(prefix + '/junctions/hyderabad/join').set(bearer(guest)).send({}).expect(200);
        const client = await socketFor(guest);
        expect(await client.timeout(3000).emitWithAck('room:join', room)).toMatchObject({ ok: true });
        const joining = await client.timeout(3000).emitWithAck('webrtc:join', { ...room, directConsent: true });
        if (!joining.ok) throw Error(joining.error.message);
        const id = joining.data.ownPeerId;
        expect(await client.timeout(3000).emitWithAck('webrtc:ready', { peerId: id })).toMatchObject({ ok: true });
        return { client, id };
      }
      const third: Session = (await http.post(prefix + '/auth/guest').set(csrf)
        .send({ nickname: 'Third session', avatar: 'moon' }).expect(201)).body;
      const left = await joinVoice(other);
      const right = await joinVoice(third);
      await new Promise(resolve => setTimeout(resolve, Math.max(0, expiry * 1000 - Date.now()) + 150));
      expect(socket.id).toBe(socketId);
      expect(await socket.timeout(3000).emitWithAck('webrtc:mic', { peerId, on: true })).toMatchObject({ ok: true });
      const remaining = new Promise<Parameters<ServerEvents['webrtc:peers']>[0]>(resolve =>
        left.client.on('webrtc:peers', function leftRoom(snapshot) {
          if (snapshot.peers.some(person => person.peerId === peerId)) return;
          left.client.off('webrtc:peers', leftRoom);
          resolve(snapshot);
        }));
      socket.disconnect();
      expect((await remaining).peers.map(person => person.peerId).sort()).toEqual([left.id, right.id].sort());
      const retried = await joinVoice(refreshed);
      expect(retried.id).not.toBe(peerId);
      const received = new Promise(resolve => right.client.once('webrtc:signal', resolve));
      expect(await left.client.timeout(3000).emitWithAck('webrtc:signal', {
        peerId: left.id, target: right.id, signalId: randomUUID(), signal: { type: 'restart' },
      })).toMatchObject({ ok: true });
      expect(await received).toMatchObject({ from: left.id, to: right.id });
      for (const client of [left.client, right.client, retried.client]) client.disconnect();
    } finally {
      socket.disconnect();
    }
  }, 12_000);

});
