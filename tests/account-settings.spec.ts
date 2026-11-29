import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { crc32, inflateSync } from 'node:zlib';
import mongoose from 'mongoose';
import supertest from 'supertest';
import { io as connect, type Socket } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { accountProfileUpdate, appearanceSettings, availableUsername, defaultNotifications, notificationSettings,
  type ClientEvents, type ServerEvents, type Session } from '@junction/shared';
import { createApp } from '../apps/api/src/app.js';
import { seedCities } from '../apps/api/src/cities.js';
import { Guests, ProfileImages, models } from '../apps/api/src/models.js';
import { encodePhoto } from '../apps/api/src/profile-images.js';

it('validates case-insensitive usernames, reserved names and independent preferences', () => {
  expect(availableUsername.parse('  New_Name  ')).toBe('new_name');
  expect(availableUsername.safeParse('Junction_support').success).toBe(false);
  expect(accountProfileUpdate.safeParse({ nickname: 'A'.repeat(30), bio: 'B'.repeat(160), avatar: 'imani' }).success).toBe(true);
  expect(accountProfileUpdate.safeParse({ nickname: '\u202e Hidden' }).success).toBe(false);
  expect(accountProfileUpdate.safeParse({ guestId: randomUUID(), bio: 'Unexpected owner' }).success).toBe(false);
  expect(appearanceSettings.partial().parse({ accent: 'Ocean' })).toEqual({ accent: 'Ocean' });
  expect(notificationSettings.partial().safeParse({ doNotDisturb: true, unknown: false }).success).toBe(false);
});

it('encodes complete fixed-size PNGs with validated length and checksums', () => {
  expect(() => encodePhoto('cover', Buffer.alloc(8))).toThrow(/cropped image/);
  for (const [kind, width, height] of [['avatar', 256, 256], ['cover', 640, 240]] as const) {
    const pixels = Buffer.alloc(width * height * 3, 91);
    const file = encodePhoto(kind, pixels);
    expect(file.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect(file.readUInt32BE(16)).toBe(width);
    expect(file.readUInt32BE(20)).toBe(height);
    const chunks = [];
    for (let offset = 8; offset < file.length;) {
      const length = file.readUInt32BE(offset);
      const end = offset + 8 + length;
      const name = file.toString('ascii', offset + 4, offset + 8);
      expect(file.readUInt32BE(end)).toBe(crc32(file.subarray(offset + 4, end)));
      if (name === 'IDAT') {
        const data = inflateSync(file.subarray(offset + 8, end));
        expect(data.length).toBe((1 + width * 3) * height);
        expect(data[0]).toBe(0);
        expect(data[1]).toBe(91);
      }
      chunks.push(name);
      offset = end + 4;
    }
    expect(chunks).toEqual(['IHDR', 'IDAT', 'IEND']);
  }
});

const database = process.env.TEST_MONGODB_URI;
const csrf = { Origin: 'http://localhost:5173', 'X-Junction-Request': '1' };
const bearer = (session: Session) => ({ Authorization: 'Bearer ' + session.accessToken, ...csrf });
type Client = Socket<ServerEvents, ClientEvents>;
describe.skipIf(!database)('MongoDB account settings and authenticated sockets', () => {
  const { app, server, io } = createApp();
  const api = supertest(app);
  const browser = supertest.agent(app);
  const sockets: Client[] = [];
  const dbName = 'junction_test_' + randomUUID().replaceAll('-', '');
  const base = '/api/v1';
  let url = '';

  beforeAll(async () => {
    await mongoose.connect(database!, { dbName, serverSelectionTimeoutMS: 5000 });
    await Promise.all(models.map(model => model.init()));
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

  async function subscribe(session: Session, join = false) {
    const socket: Client = connect(url, { auth: { token: session.accessToken }, reconnection: false, autoConnect: false });
    sockets.push(socket);
    const connected = new Promise<void>((resolve, reject) => { socket.once('connect', resolve); socket.once('connect_error', reject); });
    socket.connect();
    await connected;
    if (join) {
      await api.post(base + '/junctions/hyderabad/join').set(bearer(session)).send({}).expect(200);
      expect(await socket.timeout(3000).emitWithAck('room:join', { roomId: 'hyderabad' })).toMatchObject({ ok: true });
    }
    return socket;
  }

  it('guards settings, persists public and private fields, publishes safe updates and rotates credentials', async () => {
    const password = 'one-long-password';
    await api.get(base + '/account/settings').expect(401);
    await api.patch(base + '/account/profile').set(csrf).send({ nickname: 'Fake' }).expect(401);
    const owner: Session = (await browser.post(base + '/auth/register').set(csrf)
      .send({ username: 'alice_account', password, confirm: password }).expect(201)).body;
    const other: Session = (await api.post(base + '/auth/register').set(csrf)
      .send({ username: 'bob_account', password, confirm: password }).expect(201)).body;
    const second: Session = (await api.post(base + '/auth/login').set(csrf)
      .send({ username: 'ALICE_ACCOUNT', password }).expect(200)).body;
    const guest: Session = (await api.post(base + '/auth/guest').set(csrf).send({ nickname: 'Temporary Guest', avatar: 'moon' }).expect(201)).body;
    await api.patch(base + '/account/profile').set(bearer(guest)).send({ nickname: 'A'.repeat(25) }).expect(400);

    const [ownerSocket, secondSocket, observer] = await Promise.all([subscribe(owner, true), subscribe(second), subscribe(other, true)]);
    const profileEvent = once(observer, 'profile:updated');
    const accountEvent = once(secondSocket, 'account:updated');
    const display = 'Alexandria of Junction North';
    await api.patch(base + '/account/profile').set(bearer(owner))
      .send({ nickname: display, avatar: 'asha', bio: 'Hello from Hyderabad.', profileTheme: 'Berry', coverPreset: 'Dusk' }).expect(200);
    const [presenceProfile] = await profileEvent;
    expect(presenceProfile).toMatchObject({ nickname: display, avatar: 'asha' });
    expect(presenceProfile).not.toHaveProperty('notifications');
    await accountEvent;
    const visibleCard = await api.get(base + '/users/' + owner.guest.guestId + '/profile').set(bearer(other)).expect(200);
    expect(visibleCard.body).toMatchObject({ nickname: display, bio: 'Hello from Hyderabad.', profileTheme: 'Berry', coverPreset: 'Dusk' });
    const oldMessage = await ownerSocket.timeout(3000).emitWithAck('message:send', {
      roomId: 'hyderabad', clientMessageId: randomUUID(), content: 'Profile history entry',
    });
    expect(oldMessage).toMatchObject({ ok: true, data: { sender: { nickname: display } } });

    const avatar = Buffer.alloc(256 * 256 * 3, 120);
    await api.put(base + '/account/photo/avatar').set(bearer(owner)).type('application/octet-stream').send(avatar.subarray(0, 3)).expect(400);
    const photo = await api.put(base + '/account/photo/avatar').set(bearer(owner)).type('application/octet-stream').send(avatar).expect(200);
    expect(await ProfileImages.countDocuments({ imageId: photo.body.photo })).toBe(1);
    await api.get(base + '/profile-images/' + photo.body.photo).expect('Content-Type', /image\/png/).expect(200);
    expect(await ownerSocket.timeout(3000).emitWithAck('message:send', {
      roomId: 'hyderabad', clientMessageId: randomUUID(), content: 'Live message with new profile photo',
    })).toMatchObject({ ok: true, data: { sender: { photo: photo.body.photo } } });
    const afterPhoto = await api.get(base + '/junctions/hyderabad/messages').set(bearer(other)).expect(200);
    expect(afterPhoto.body.messages).toEqual(expect.arrayContaining([expect.objectContaining({ sender: expect.objectContaining({ photo: photo.body.photo }) })]));
    await api.delete(base + '/account/photo/avatar').set(bearer(owner)).expect(200);
    await api.get(base + '/profile-images/' + photo.body.photo).expect(404);

    await api.patch(base + '/account/appearance').set(bearer(owner)).send({ mode: 'Light', accent: 'Ocean', chatBackground: 'Waves' }).expect(200);
    await api.patch(base + '/account/appearance').set(bearer(owner)).send({ seasonal: true }).expect(200);
    await api.patch(base + '/account/notifications').set(bearer(owner)).send({ doNotDisturb: true }).expect(200);
    const own = await api.get(base + '/account/settings').set(bearer(second)).expect(200);
    expect(own.body.profile).toMatchObject({ appearance: { mode: 'Light', accent: 'Ocean', chatBackground: 'Waves', seasonal: true },
      notifications: { ...defaultNotifications, doNotDisturb: true } });
    expect(own.body.sessions).toHaveLength(2);
    expect(own.body.sessions[0]).not.toHaveProperty('sessionId');

    await api.patch(base + '/account/username').set(bearer(owner)).send({ username: 'BOB_ACCOUNT', currentPassword: password }).expect(409);
    await api.patch(base + '/account/username').set(bearer(owner)).send({ username: 'new_alice', currentPassword: password }).expect(200);
    await api.patch(base + '/account/username').set(bearer(owner)).send({ username: 'next_alice', currentPassword: password })
      .expect(409).expect(({ body }) => expect(body.error.code).toBe('USERNAME_COOLDOWN'));
    await api.post(base + '/account/sessions/revoke').set(bearer(owner)).send({ currentPassword: password }).expect(200);
    await api.get(base + '/account/settings').set(bearer(second)).expect(401);
    const changed = await browser.post(base + '/auth/password').set(bearer(owner))
      .send({ currentPassword: password, password: 'another-long-password' }).expect(200);
    expect(changed.body.recoveryCode).toMatch(/^[A-Za-z0-9_-]{43}$/);
    await api.get(base + '/account/settings').set(bearer(owner)).expect(401);
    await api.get(base + '/account/settings').set(bearer(changed.body)).expect(200);
    expect(await Guests.findOne({ guestId: owner.guest.guestId }).lean()).toMatchObject({ username: 'new_alice' });
  }, 20_000);
});
