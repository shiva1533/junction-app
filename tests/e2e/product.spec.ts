import { expect, test, type Route } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';

const output = resolve('apps/web/dist');
const mime: Record<string, string> = { js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', webp: 'image/webp', woff2: 'font/woff2', html: 'text/html' };

function socketFixture(receive: (event: string, data: any, reply: (data: unknown) => void, sid: string) => void = () => {}) {
  type Connection = { queued: string[]; poll?: (packets: string[]) => void };
  const connections = new Map<string, Connection>();
  let sequence = 0;
  function push(sid: string, packet: string) {
    const connection = connections.get(sid);
    if (!connection) return;
    if (connection.poll) {
      const deliver = connection.poll;
      connection.poll = undefined;
      deliver([packet]);
    } else connection.queued.push(packet);
  }
  return {
    emit: (sid: string, event: string, data?: unknown) => push(sid, '42' + JSON.stringify(data === undefined ? [event] : [event, data])),
    ids: () => [...connections.keys()],
    close: () => { for (const sid of connections.keys()) push(sid, '1'); },
    async route(route: Route, url: URL) {
      const sid = url.searchParams.get('sid');
      if (!sid) {
        const id = 'fixture-' + ++sequence;
        connections.set(id, { queued: [] });
        return route.fulfill({ body: '0' + JSON.stringify({ sid: id, upgrades: [], pingInterval: 25000, pingTimeout: 20000, maxPayload: 1000000 }) });
      }
      const connection = connections.get(sid);
      if (!connection) return route.fulfill({ status: 400 });
      if (route.request().method() === 'POST') {
        for (const packet of (route.request().postData() ?? '').split('\x1e')) {
          if (packet.startsWith('40')) push(sid, '40' + JSON.stringify({ sid: sid + '-socket' }));
          const match = /^42(\d+)\[(.*)\]$/.exec(packet);
          if (!match) continue;
          const [event, data] = JSON.parse('[' + match[2] + ']');
          receive(event, data, payload => push(sid, '43' + match[1] + JSON.stringify([{ ok: true, data: payload }])), sid);
        }
        return route.fulfill({ body: 'ok' });
      }
      const packets = connection.queued.length ? connection.queued.splice(0) :
        await new Promise<string[]>(deliver => { connection.poll = deliver; });
      return route.fulfill({ body: packets.join('\x1e') });
    },
  };
}

test('room chat stays mounted through desktop, tablet and mobile layout changes', async ({ page }) => {
  test.skip(process.env.TEST_PRODUCT_UI !== '1', 'Build the app and set TEST_PRODUCT_UI=1 to run this UI fixture.');
  const guest = { guestId: '3f366c3d-1111-4333-a54d-54e97a12fe11', nickname: 'Room Guest', avatar: 'moon',
    appearance: { mode: 'Light', accent: 'Violet', chatBackground: 'Dots', seasonal: false } };
  const room = { slug: 'hyderabad', name: 'Hyderabad Junction', city: 'Hyderabad', category: 'Hangout', description: 'Meet new people.',
    image: '/cities/hyderabad.svg', online: 1, voice: 1, onlineAvatars: ['moon'] };
  const destination = { ...room, slug: 'pune', name: 'Pune Junction', city: 'Pune', online: 0, voice: 0, onlineAvatars: [] };
  const blockedRoom = { ...room, slug: 'blocked-fixture', name: 'Restricted Junction' };
  const sender = { guestId: '3f366c3d-2222-4333-a54d-54e97a12fe11', nickname: 'Room Friend', avatar: 'wave' };
  const thread = { id: 'dm-room-friends', name: 'Room Friends', kind: 'group', members: [guest, sender], unread: 2, avatar: 'wave', owner: false, muted: false };
  const message = (number: number, content: string, clientMessageId = guest.guestId) => ({
    id: number.toString(16).padStart(24, '0'), clientMessageId, roomId: room.slug, sender: guest,
    content, replyTo: null, reactions: {}, version: 1, generation: 0, createdAt: '2026-11-01T10:00:00.000Z',
  });
  const history = Array.from({ length: 30 }, (_, index) => message(index, 'History ' + (index + 1)));
  const voiceSnapshot = { roomId: room.slug, space: 1, ownPeerId: guest.guestId,
    peers: [{ ...guest, peerId: guest.guestId, microphone: false, hand: false }] };
  let latest = message(32, '');
  let accessToken = 'fixture';
  let refreshes = 0;
  let expireAuth = false;
  const renewedTokens: string[] = [];
  let joins = 0;
  let roomSocket = '';
  let roomLeaves = 0;
  let mediaJoins = 0;
  let mediaLeaves = 0;
  let destinationAttempts = 0;
  let exitAttempts = 0;
  const socket = socketFixture((event, data, reply, sid) => {
    if (event === 'session:renew') { renewedTokens.push(data.token); reply(null); }
    if (event === 'room:join') {
      if (data.roomId === room.slug) { joins++; roomSocket = sid; }
      reply([guest]);
    }
    if (event === 'message:send') {
      latest = message(32, data.content, data.clientMessageId);
      reply(latest);
      socket.emit(sid, 'message:new', latest);
    }
    if (event === 'message:reaction' && data.messageId === latest.id) {
      latest = { ...latest, reactions: { [data.emoji]: [guest.guestId] }, version: latest.version + 1 };
      reply(latest);
    }
    if (event === 'webrtc:join') { mediaJoins++; reply(voiceSnapshot); }
    if (event === 'webrtc:ready') reply(voiceSnapshot);
    if (event === 'webrtc:mic') reply(null);
    if (event === 'webrtc:leave') { mediaLeaves++; reply(null); }
    if (event === 'webrtc:hand') {
      reply(null);
      socket.emit(sid, 'webrtc:peers', { ...voiceSnapshot, peers: [{ ...voiceSnapshot.peers[0], hand: data.up }] });
    }
    if (event === 'room:quick-reaction') {
      reply(null);
      socket.emit(sid, 'room:quick-reaction', { id: data.eventId, peerId: data.peerId, emoji: data.emoji });
    }
    if (event === 'screen:request') reply({ shareId: guest.guestId });
    if (event === 'screen:started') {
      reply(null);
      socket.emit(sid, 'webrtc:peers', { ...voiceSnapshot, screen: { peerId: guest.guestId, shareId: data.shareId, audio: false } });
    }
    if (event === 'screen:stopped') {
      reply(null);
      socket.emit(sid, 'webrtc:peers', voiceSnapshot);
    }
    if (event === 'match:queue') {
      reply(null);
      socket.emit(sid, 'match:state', { status: 'waiting' });
    }
    if (event === 'match:cancel') {
      reply(null);
      socket.emit(sid, 'match:state', { status: 'idle' });
    }
  });
  await page.addInitScript(() => {
    const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    const audioTracks: MediaStreamTrack[] = [];
    Object.assign(window, { junctionTestMicStates: () => audioTracks.map(track => track.readyState) });
    navigator.mediaDevices.getUserMedia = async constraints => {
      const stream = await getUserMedia(constraints);
      audioTracks.push(...stream.getAudioTracks());
      return stream;
    };
    navigator.mediaDevices.getDisplayMedia = async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 640;
      canvas.height = 360;
      const painting = canvas.getContext('2d')!;
      const stream = canvas.captureStream(5);
      const timer = setInterval(() => {
        if (stream.getVideoTracks()[0].readyState === 'ended') { clearInterval(timer); return; }
        painting.fillStyle = '#304739';
        painting.fillRect(0, 0, canvas.width, canvas.height);
      }, 100);
      return stream;
    };
  });
  await page.route('https://junction.example/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    if (path === '/socket.io/') return socket.route(route, url);
    if (path === '/api/v1/auth/refresh') {
      refreshes++;
      return route.fulfill({ json: { guest, accessToken, expiresAt: Date.now() + 7_200_000 } });
    }
    if (path === '/api/v1/auth/session') {
      if (!expireAuth) return route.fulfill({ json: guest });
      expireAuth = false;
      return route.fulfill({ status: 401, json: { error: { code: 'SESSION_REQUIRED', message: 'Refresh the session' } } });
    }
    if (path === '/api/v1/moderation/access') return route.fulfill({ json: { allowed: false } });
    if (path === '/api/v1/junctions') return route.fulfill({ json: { online: 1, rooms: [room, destination, blockedRoom,
      { ...destination, slug: 'closed-fixture', name: 'Full Junction', full: true },
      { ...destination, slug: 'protected-fixture', name: 'Protected Junction', protected: true },
      { ...destination, slug: 'private-fixture', name: 'Private Junction', visibility: 'private' },
    ] } });
    if (path === '/api/v1/junctions/hyderabad') return route.fulfill({ json: room });
    if (path === '/api/v1/junctions/hyderabad/join') return route.fulfill({ json: {} });
    if (path === '/api/v1/junctions/hyderabad/leave') { roomLeaves++; return route.fulfill({ json: null }); }
    if (path === '/api/v1/junctions/blocked-fixture') return route.fulfill({ json: blockedRoom });
    if (path === '/api/v1/junctions/blocked-fixture/join') return route.fulfill({
      status: 403, json: { error: { code: 'FORBIDDEN', message: 'Admission denied.' } },
    });
    if (path === '/api/v1/junctions/pune') return route.fulfill({ json: destination });
    if (path === '/api/v1/junctions/pune/join') {
      if (++destinationAttempts === 1) return route.fulfill({ status: 409, json: { error: { code: 'ROOM_FULL', message: 'Room filled up.' } } });
      return route.fulfill({ json: {} });
    }
    if (path === '/api/v1/junctions/pune/leave') {
      if (++exitAttempts === 1) return route.fulfill({ status: 503, json: { error: { code: 'NETWORK', message: 'Cleanup unavailable.' } } });
      return route.fulfill({ json: null });
    }
    if (path === '/api/v1/junctions/pune/messages' || path === '/api/v1/junctions/' + thread.id + '/messages')
      return route.fulfill({ json: { messages: [], nextCursor: null, generation: 0 } });
    if (path === '/api/v1/conversations') return route.fulfill({ json: [thread] });
    if (path === '/api/v1/conversations/' + thread.id + '/notifications') {
      thread.muted = route.request().postDataJSON().muted;
      return route.fulfill({ json: { muted: thread.muted } });
    }
    if (path === '/api/v1/friends') return route.fulfill({ json: { people: [], cursor: null } });
    if (path === '/api/v1/friends/requests') return route.fulfill({ json: { people: [], cursor: null, pendingIncoming: 0 } });
    if (path === '/api/v1/junctions/hyderabad/messages') return route.fulfill({ json: { messages: history, nextCursor: null, generation: 0 } });
    if (path === '/api/v1/voice/config') return route.fulfill({ json: { mode: 'all', iceServers: [], timeoutMs: 8000, bitrate: 20000 } });
    const asset = path.startsWith('/assets/') || path.startsWith('/fonts/') || path.startsWith('/cities/') || path === '/headphones.webp' || path === '/junction.svg' ? resolve(output, '.' + path) : resolve(output, 'index.html');
    if (!asset.startsWith(output + sep) || path.startsWith('/api/')) return route.fulfill({ status: 404 });
    return route.fulfill({ body: await readFile(asset), contentType: mime[asset.split('.').at(-1)!] });
  });
  try {
    const desktop = test.info().project.name === 'desktop';
    await page.setViewportSize(desktop ? { width: 1440, height: 800 } : { width: 390, height: 760 });
    await page.goto('https://junction.example/junction/hyderabad');
    const chat = page.getByRole('complementary', { name: 'Room chat' });
    const nav = page.getByRole('complementary', { name: 'Junction navigation' });
    const voice = page.getByRole('heading', { name: 'Voice lounge' });
    const toggle = page.getByRole('button', { name: 'Chat', exact: true });
    const composer = page.getByRole('textbox', { name: 'Message' });
    await expect(voice).toBeVisible();
    await expect(page.getByRole('region', { name: 'In voice' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Accept and enable voice' }).click();
    await expect(page.getByText('1 in voice', { exact: true })).toBeVisible();
    await expect(page.getByText('Room Guest (you)')).toBeVisible();
    const roster = { roomId: room.slug, participants: [guest, sender] };
    const inVoice = page.getByRole('region', { name: 'In voice' });
    const listening = page.getByRole('region', { name: 'Listening' });
    socket.emit(roomSocket, 'room:participants', { ...roster, voiceGuestIds: [guest.guestId] });
    await expect(listening.getByRole('button', { name: sender.nickname })).toBeVisible();
    expect((await listening.boundingBox())!.y).toBeGreaterThan((await inVoice.boundingBox())!.y);
    socket.emit(roomSocket, 'room:participants', { ...roster, voiceGuestIds: [guest.guestId, sender.guestId] });
    await expect(inVoice.getByRole('button', { name: sender.nickname })).toBeVisible();
    await expect(listening).toHaveCount(0);
    socket.emit(roomSocket, 'room:participants', { ...roster, voiceGuestIds: [guest.guestId] });
    await expect(listening.getByRole('button', { name: sender.nickname })).toBeVisible();
    await expect(page.locator('html')).toHaveCSS('background-color', 'rgb(245, 248, 252)');
    if (!desktop) {
      const mic = await page.getByRole('button', { name: 'Unmute microphone' }).boundingBox();
      const leave = await page.getByRole('button', { name: 'Leave voice', exact: true }).boundingBox();
      expect(Math.abs(mic!.y - leave!.y)).toBeLessThan(2);
    }
    await expect(page.getByRole('heading', { name: 'Hyderabad Junction' })).toHaveCSS('font-family', /Inter/);
    await expect(page.getByRole('heading', { name: 'Hyderabad Junction' })).toHaveCSS('font-size', desktop ? '18px' : '15px');
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await page.screenshot({ path: test.info().outputPath('light-room.png') });
    await expect(page.getByRole('navigation', { name: 'Discovery navigation' })).toBeHidden();
    const mini = page.getByRole('region', { name: 'Active Junction voice' });
    const tracks = () => page.evaluate(() => (window as unknown as { junctionTestMicStates: () => string[] }).junctionTestMicStates());
    await page.getByRole('button', { name: 'Unmute microphone' }).click();
    await expect(page.getByLabel('Microphone on', { exact: true })).toBeVisible();
    expect(await tracks()).toEqual(['live']);
    accessToken = 'rotated-fixture';
    expireAuth = true;
    for (const sid of socket.ids()) socket.emit(sid, 'account:updated');
    await expect.poll(() => renewedTokens).toEqual(['rotated-fixture']);
    await expect(page.getByLabel('Microphone on', { exact: true })).toBeVisible();
    expect(await tracks()).toEqual(['live']);
    expect(joins).toBe(1);
    expect(mediaJoins).toBe(1);
    expect(mediaLeaves).toBe(0);
    await page.getByRole('link', { name: 'Back to Discover' }).click();
    await expect(page.getByRole('heading', { name: 'Explore Rooms.' })).toBeVisible();
    await expect(mini).toBeInViewport();
    const title = page.getByRole('heading', { name: 'Explore Rooms.' });
    const titleFont = await title.evaluate(element => getComputedStyle(element).fontSize);
    const miniFont = await mini.locator('strong').evaluate(element => getComputedStyle(element).fontSize);
    await expect(page.locator('.compact-room-avatars .avatar-moon').first()).toBeVisible();
    await page.locator('html').evaluate(root => { root.dataset.mode = 'Dark'; });
    await expect(page.locator('html')).toHaveCSS('background-color', 'rgb(0, 0, 0)');
    await expect(title).toHaveCSS('font-size', titleFont);
    await expect(mini.locator('strong')).toHaveCSS('font-size', miniFont);
    await page.locator('html').evaluate(root => { root.dataset.mode = 'Light'; });
    await expect.poll(() => page.locator('.compact-room-media img').first().evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(320);
    await page.screenshot({ path: test.info().outputPath('discover-active-voice.png') });
    await expect(mini.getByRole('button', { name: 'Mute microphone' })).toBeVisible();
    if (!desktop) {
      const dock = page.getByRole('navigation', { name: 'Discovery navigation' });
      expect((await mini.boundingBox())!.y + (await mini.boundingBox())!.height).toBeLessThanOrEqual((await dock.boundingBox())!.y);
    }
    const beforeSwitch = refreshes;
    await page.getByRole('button', { name: 'Join Restricted Junction' }).click();
    await page.getByRole('dialog', { name: 'Switch Junction?' }).getByRole('button', { name: 'Switch Junction' }).click();
    await expect(page.getByText('Admission denied.', { exact: true })).toBeVisible();
    expect(refreshes).toBe(beforeSwitch);
    await expect(mini.getByRole('button', { name: 'Mute microphone' })).toBeVisible();
    expect(await tracks()).toEqual(['live']);
    await mini.getByRole('link', { name: 'Reopen Hyderabad Junction' }).click();
    await page.getByRole('link', { name: 'Back to Discover' }).click();
    await mini.getByRole('button', { name: 'Mute speaker' }).click();
    await expect(mini.getByRole('button', { name: 'Enable speaker audio' })).toBeVisible();
    await mini.getByRole('button', { name: 'Enable speaker audio' }).click();
    await mini.getByRole('button', { name: 'Mute microphone' }).click();
    await expect(mini.getByRole('button', { name: 'Unmute microphone' })).toBeVisible();
    await expect.poll(tracks).toEqual(['ended']);
    await mini.getByRole('button', { name: 'Unmute microphone' }).click();
    await expect(mini.getByRole('button', { name: 'Mute microphone' })).toBeVisible();
    await page.getByRole('navigation', { name: 'Discovery navigation' }).getByRole('link', { name: 'Messages', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Messages', exact: true })).toBeVisible();
    await expect(mini).toBeInViewport();
    if (desktop) {
      await page.getByRole('navigation', { name: 'Social navigation' }).getByRole('button', { name: 'Friends' }).click();
      const friends = page.getByRole('dialog', { name: 'Friends' });
      await expect(friends).toBeVisible();
      await friends.getByRole('button', { name: 'Close', exact: true }).click();
    } else {
      await page.getByRole('navigation', { name: 'Discovery navigation' }).getByRole('link', { name: 'Friends', exact: true }).click();
      await expect(page.getByRole('region', { name: 'Friends' })).toBeVisible();
    }
    expect(await tracks()).toEqual(['ended', 'live']);
    await mini.getByRole('link', { name: 'Reopen Hyderabad Junction' }).click();
    await expect(mini).toHaveCount(0);
    await expect(page.getByLabel('Microphone on', { exact: true })).toBeVisible();
    await page.goBack();
    await expect(mini.getByRole('button', { name: 'Mute microphone' })).toBeVisible();
    expect(joins).toBe(1);
    expect(mediaJoins).toBe(1);
    expect(mediaLeaves).toBe(0);
    await mini.getByRole('button', { name: 'Leave voice', exact: true }).click();
    await expect(mini).toHaveCount(0);
    await expect.poll(tracks).toEqual(['ended', 'ended']);
    await expect.poll(() => mediaLeaves).toBe(1);
    await page.goForward();
    await expect(page.getByRole('button', { name: 'Rejoin Voice' })).toBeVisible();
    await page.getByRole('button', { name: 'Rejoin Voice' }).click();
    await expect(page.getByLabel('Microphone off', { exact: true })).toBeVisible();
    mediaLeaves = 0;

    await page.getByRole('button', { name: 'Explore Junctions' }).click();
    const explorer = page.getByRole('dialog', { name: 'Explore Junctions' });
    await expect(explorer.getByRole('button', { name: 'Current' })).toBeDisabled();
    await expect(explorer.getByRole('button', { name: 'Full Junction is full' })).toBeDisabled();
    const currentCard = explorer.getByRole('article').first();
    await expect(currentCard).toHaveAttribute('aria-current', 'true');
    await expect(currentCard.getByRole('heading', { name: room.name })).toBeVisible();
    await expect(currentCard.getByText(room.description)).toBeVisible();
    await expect(currentCard.locator('.compact-room-avatars .avatar')).toHaveCount(1);
    await explorer.getByText('Filters', { exact: true }).click();
    await expect(explorer.getByLabel('Junction category')).toBeVisible();
    await explorer.getByText('Filters', { exact: true }).click();
    await expect(explorer.getByLabel('Junction category')).toBeHidden();
    await expect(explorer.getByText('Private Junction', { exact: true })).toHaveCount(0);
    await explorer.getByRole('button', { name: 'Join Protected Junction' }).click();
    await expect(explorer.getByLabel('Room password for Protected Junction')).toBeInViewport();
    await expect(explorer.getByLabel('Room password for Protected Junction')).toBeFocused();
    await explorer.getByRole('button', { name: 'Cancel', exact: true }).click();
    await explorer.getByLabel('Search Junctions').fill('Pune');
    await explorer.getByRole('button', { name: 'Join Pune Junction' }).click();
    await expect(explorer.getByText('Room filled up.')).toBeVisible();
    expect(roomLeaves).toBe(0);
    expect(mediaLeaves).toBe(0);
    await explorer.getByRole('button', { name: 'Close' }).click();
    await expect(page.getByRole('button', { name: 'Explore Junctions' })).toBeFocused();
    await expect(page.getByRole('button', { name: /raise hand|lower hand/i })).toHaveCount(0);
    await page.getByLabel('Reactions', { exact: true }).click();
    const emojis = page.getByRole('group', { name: 'Voice emojis' });
    await expect(emojis.getByRole('button')).toHaveCount(10);
    await emojis.getByRole('button', { name: 'Heart', exact: true }).click();
    await expect(page.getByRole('img', { name: 'Heart reaction' })).toBeVisible();
    await expect(page.getByRole('img', { name: 'Heart reaction' })).toHaveCount(0);
    await page.bringToFront();
    const incoming = { id: 'notice-1', kind: 'groupMessages', roomId: thread.id, sender,
      groupName: thread.name, preview: 'Hey from the group', createdAt: new Date().toISOString() };
    for (const sid of socket.ids()) {
      socket.emit(sid, 'notification:message', incoming);
      socket.emit(sid, 'notification:message', { ...incoming, id: 'notice-2', preview: 'Latest from the group' });
      socket.emit(sid, 'notification:message', incoming);
    }
    const alerts = page.getByRole('complementary', { name: 'New messages' });
    await expect(alerts.getByText('Latest from the group')).toBeVisible();
    await expect(alerts.getByLabel('2 new messages')).toBeVisible();
    await alerts.getByRole('button', { name: /Room Friends/ }).click();
    const overlay = page.getByRole('dialog', { name: 'Messages' });
    await expect(overlay.getByRole('heading', { name: thread.name })).toBeVisible();
    await expect(page).toHaveURL(/junction\/hyderabad$/);
    expect(mediaLeaves).toBe(0);
    await overlay.getByRole('button', { name: 'Mute conversation', exact: true }).click();
    await expect(overlay.getByRole('button', { name: 'Unmute conversation', exact: true })).toBeVisible();
    await overlay.getByRole('button', { name: 'Close', exact: true }).click();
    for (const sid of socket.ids()) {
      socket.emit(sid, 'notification:message', { ...incoming, id: 'muted-notice', preview: 'Muted preview' });
      socket.emit(sid, 'notification:message', { ...incoming, id: 'own-notice', roomId: 'dm-own', sender: guest });
      socket.emit(sid, 'notification:message', { id: 'direct-notice', roomId: 'dm-direct', kind: 'privateMessages',
        sender, createdAt: new Date().toISOString() });
    }
    await expect(alerts.getByText('New message received', { exact: true })).toBeVisible();
    await expect(alerts.getByText('Muted preview', { exact: true })).toHaveCount(0);
    await expect(alerts.getByRole('button', { name: /Dismiss message alert/ })).toHaveCount(1);
    await page.getByRole('button', { name: 'Invite someone' }).click();
    const invite = page.getByRole('dialog', { name: 'Invite someone' });
    await expect(invite.getByLabel('Room link')).toHaveValue('https://junction.example/junction/hyderabad');
    await invite.getByRole('button', { name: 'Close' }).click();
    await expect(page.getByLabel('Microphone off', { exact: true })).toBeVisible();
    await expect(page.getByLabel('Playback volume')).toBeHidden();
    const settings = page.getByLabel('Voice settings', { exact: true });
    await settings.click();
    await expect(page.getByLabel('Playback volume')).toBeInViewport();
    await page.getByLabel('Voice quality').selectOption('saver');
    await page.getByLabel('Voice quality').press('Escape');
    await expect(settings).toBeFocused();
    await expect(page.getByLabel('Playback volume')).toBeHidden();
    const findMatch = page.getByRole('button', { name: 'Find a private voice match' });
    await expect(findMatch).toBeHidden();
    await page.getByLabel('Room actions', { exact: true }).click();
    await findMatch.click();
    await expect(page.getByText('Looking for a match')).toBeVisible();
    await page.getByRole('button', { name: 'Cancel match' }).click();
    await expect(page.getByText('Looking for a match')).toBeHidden();
    await page.getByRole('button', { name: 'Share Screen', exact: true }).click();
    const stage = page.getByRole('region', { name: 'Shared screen' });
    const picture = stage.locator('.screen-picture');
    await expect(stage.getByText('Live screen')).toBeVisible();
    await expect(stage.getByRole('button', { name: 'Fullscreen shared screen' })).toBeVisible();
    const normalHeight = (await picture.boundingBox())!.height;
    await stage.getByRole('button', { name: 'Theater' }).click();
    await expect.poll(async () => (await picture.boundingBox())!.height).toBeGreaterThan(normalHeight);
    await stage.getByRole('button', { name: 'Stop Sharing', exact: true }).click();
    await expect(stage).toHaveCount(0);
    await expect(alerts.getByText('New message received', { exact: true })).toBeHidden({ timeout: 6500 });
    await page.getByRole('button', { name: 'Room information' }).click();
    const info = page.getByRole('dialog', { name: 'Room information' });
    await expect(info.getByText(room.description)).toBeVisible();
    await info.getByRole('button', { name: 'Close', exact: true }).click();
    if (desktop) {
      for (const width of [360, 375, 390, 414, 430, 768, 1024, 1280, 1440, 1920]) {
        await page.setViewportSize({ width, height: 800 });
        await expect(page.getByRole('button', { name: 'Unmute microphone' })).toBeInViewport();
        await expect(page.getByRole('button', { name: 'Leave voice', exact: true })).toBeInViewport();
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      }
      await expect(nav).toBeVisible();
      await expect(chat).toBeVisible();
      const bounds = (await chat.boundingBox())!;
      expect(bounds.x).toBeGreaterThan((await voice.boundingBox())!.x);
      expect(bounds.width).toBeGreaterThanOrEqual(340);
      expect(bounds.width).toBeLessThanOrEqual(400);
      await page.setViewportSize({ width: 900, height: 700 });
      const navToggle = page.getByRole('button', { name: 'Toggle Junction navigation' });
      await expect(nav).toBeHidden();
      await navToggle.click();
      await expect(nav).toBeVisible();
      await expect(navToggle).toHaveAttribute('aria-expanded', 'true');
      await navToggle.click();
      await expect(nav).toBeHidden();
      await expect(chat).toBeVisible();
      const tabletChat = page.getByRole('button', { name: 'Chat', exact: true });
      await tabletChat.click();
      await expect(chat).toBeHidden();
      await tabletChat.click();
      await expect(chat).toBeVisible();
    } else {
      await expect(chat).toBeHidden();
      await toggle.click();
      await expect(chat.getByRole('button', { name: 'Close chat' })).toBeFocused();
      await expect(voice).toBeHidden();
      await expect(page.getByRole('button', { name: 'Unmute microphone' })).toBeVisible();
    }
    await expect(chat.getByText('History 30', { exact: true })).toBeAttached();
    await composer.fill('Draft survives');
    const list = chat.locator('.message-list');
    await expect(list).toHaveCSS('background-image', /radial-gradient/);
    socket.emit(roomSocket, 'profile:updated', { guestId: guest.guestId, avatar: 'asha', nickname: 'Renamed Guest' });
    await expect(list.getByText('Renamed Guest', { exact: true })).toBeAttached();
    await list.evaluate(node => { node.scrollTop = 80; });
    await expect.poll(() => list.evaluate(node => node.scrollTop)).toBe(80);
    if (desktop) await page.setViewportSize({ width: 320, height: 640 });
    else await chat.getByRole('button', { name: 'Close chat' }).click();
    await expect(chat).toBeHidden();
    await expect(voice).toBeVisible();
    const roomMessage = { ...message(31, 'Arrived while closed'), sender, createdAt: new Date().toISOString() };
    socket.emit(roomSocket, 'message:new', roomMessage);
    socket.emit(roomSocket, 'message:new', roomMessage);
    const roomAlert = alerts.getByRole('button', { name: /Room Friend.*Arrived while closed/ });
    await expect(roomAlert).toBeInViewport();
    await expect(alerts.getByLabel('2 new messages')).toHaveCount(0);
    await roomAlert.click();
    await expect(roomAlert).toHaveCount(0);
    await expect(composer).toHaveValue('Draft survives');
    await expect(chat.getByText('Arrived while closed', { exact: true })).toBeAttached();
    await expect.poll(() => list.evaluate(node => node.scrollTop)).toBe(80);
    await page.setViewportSize({ width: 320, height: 440 });
    await expect(composer).toBeInViewport();
    await expect(page.getByRole('button', { name: 'Send message' })).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    await page.getByRole('button', { name: 'Send message' }).click();
    await expect(chat.getByText('Draft survives', { exact: true })).toHaveCount(1);
    await expect(chat.getByText('Draft survives', { exact: true })).toBeInViewport();
    await expect(alerts.getByRole('button', { name: /Draft survives/ })).toHaveCount(0);
    const sent = chat.locator('.message').filter({ hasText: 'Draft survives' });
    const actions = sent.getByLabel('Message actions', { exact: true });
    await actions.focus();
    await actions.press('Enter');
    await sent.getByRole('button', { name: 'Choose reaction 👍' }).click();
    await expect(sent.getByRole('button', { name: 'React 👍' })).toHaveAttribute('aria-pressed', 'true');
    await actions.click();
    await sent.getByRole('button', { name: /Reply to/ }).click();
    await expect(chat.getByText(/Replying to .*Draft survives/)).toBeVisible();
    await expect(composer).toBeFocused();
    expect(joins).toBe(1);
    await chat.getByRole('button', { name: 'Close chat' }).click();
    await page.getByRole('button', { name: 'Leave voice', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Rejoin Voice' })).toBeVisible();
    await expect(page).toHaveURL(/junction\/hyderabad$/);
    await toggle.click();
    await expect(chat.getByText('Draft survives', { exact: true })).toHaveCount(1);
    await chat.getByRole('button', { name: 'Close chat' }).click();
    await page.getByRole('button', { name: 'Rejoin Voice' }).click();
    await expect(page.getByLabel('Microphone off', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Explore Junctions' }).click();
    await explorer.getByLabel('Search Junctions').fill('Pune');
    await explorer.getByRole('button', { name: 'Join Pune Junction' }).click();
    await expect(page).toHaveURL(/junction\/pune$/);
    await expect(page.getByRole('heading', { name: 'Pune Junction' })).toBeVisible();
    expect(roomLeaves).toBe(1);
    await expect.poll(() => refreshes).toBe(beforeSwitch + 1);
    await expect(page.getByLabel('Microphone off', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Share Screen', exact: true }).click();
    await expect(stage.getByText('Live screen')).toBeVisible();
    const leave = page.getByRole('button', { name: 'Leave Junction', exact: true });
    const confirm = page.getByRole('dialog', { name: 'Leave Junction?' });
    await leave.click();
    await confirm.getByRole('button', { name: 'Stay here' }).click();
    await expect(stage.getByText('Live screen')).toBeVisible();
    await leave.click();
    await confirm.getByRole('button', { name: 'Leave Junction', exact: true }).click();
    await expect(page).toHaveURL('https://junction.example/');
    await expect(page.getByText(/Server cleanup could not be confirmed/)).toBeVisible();
    await expect.poll(() => exitAttempts).toBe(2);
    await page.goto('https://junction.example/junction/pune');
    await expect(page.getByRole('button', { name: 'Join Junction', exact: true })).toBeVisible();
    expect(destinationAttempts).toBe(2);
  } finally {
    socket.close();
  }
});

test('dark slate discovery, account tabs and optional guest entry at the project viewport', async ({ page }) => {
  test.skip(process.env.TEST_PRODUCT_UI !== '1', 'Build the app and set TEST_PRODUCT_UI=1 to run this UI fixture.');
  await page.route('https://junction.example/**', async route => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/api/v1/auth/refresh') {
      return route.fulfill({ status: 401, json: { error: { code: 'SESSION_REQUIRED', message: 'Sign in' } } });
    }
    if (pathname === '/api/v1/junctions/random') return route.fulfill({ json: { slug: 'pune', name: 'Pune Junction' } });
    if (pathname === '/api/v1/junctions') {
      return route.fulfill({ json: { online: 0, rooms: [
        { slug: 'hyderabad', city: 'Hyderabad', name: 'Hyderabad Junction', category: 'Hangout',
          description: 'Meet new people.', online: 0, voice: 0, lastActivityAt: null, image: '/cities/hyderabad.svg' },
        { slug: 'pune', city: 'Pune', name: 'Pune Junction', category: 'Tech',
          description: 'Trade ideas.', online: 0, voice: 0, lastActivityAt: null, image: '/cities/pune.svg' },
      ] } });
    }
    const asset = pathname.startsWith('/assets/') || pathname.startsWith('/fonts/') || pathname.startsWith('/cities/') || pathname === '/headphones.webp' || pathname === '/junction.svg'
      ? resolve(output, '.' + pathname) : resolve(output, 'index.html');
    if (!asset.startsWith(output + sep) || pathname.startsWith('/api/')) return route.fulfill({ status: 404 });
    return route.fulfill({ body: await readFile(asset), contentType: mime[asset.split('.').at(-1)!] ?? 'application/octet-stream' });
  });
  await page.goto('https://junction.example/');
  await expect(page.getByRole('heading', { name: 'Explore Rooms.' })).toBeVisible();
  const heroArt = page.locator('.hero-art');
  await expect.poll(() => heroArt.evaluate(img => (img as HTMLImageElement).naturalWidth)).toBe(540);
  await expect.poll(() => page.evaluate(async () => (await document.fonts.load('16px Inter')).some(font => font.status === 'loaded'))).toBe(true);
  await expect(page.getByText('2 public rooms', { exact: true })).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Discovery navigation' });
  const mobileNav = test.info().project.name === 'mobile' ? 'link' : 'button';
  await expect(nav.getByRole(mobileNav, { name: 'Discover', exact: true })).toHaveCount(1);
  await expect(page.getByRole('link', { name: 'Messages', exact: true })).toHaveCount(1);
  await expect(nav.getByRole(mobileNav, { name: 'Friends', exact: true })).toHaveCount(1);
  if (mobileNav === 'link') {
    for (const width of [360, 375, 390, 414, 430]) {
      await page.setViewportSize({ width, height: 800 });
      await expect(nav.getByRole('link', { name: 'My Rooms', exact: true })).toBeInViewport();
      await expect(nav.getByRole('link', { name: 'Discover', exact: true })).toHaveAttribute('aria-current', 'page');
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
  }
  await expect(page.getByRole('button', { name: 'Shuffle Junction' })).toHaveCount(0);
  await expect(page.getByRole('group', { name: 'Filter by category' })).toHaveCount(0);
  await expect(page.getByRole('group', { name: 'Discovery views' })).toHaveCount(0);
  await expect(page.getByLabel('Sort Junctions')).toHaveValue('Most Active');
  await page.getByLabel('Sort Junctions').selectOption('Most Voice Participants');
  await expect(page.locator('html')).toHaveAttribute('data-mode', 'Dark');
  await expect(page.locator('html')).toHaveAttribute('data-accent', 'Slate');
  await expect(page.locator('html')).toHaveCSS('background-color', 'rgb(0, 0, 0)');
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', /^#(?:000|000000)$/);
  await expect(page.locator('.junction-card')).toHaveCount(2);
  const firstCard = page.locator('.junction-card').first();
  await expect(firstCard.locator('.compact-room-title')).toHaveCSS('font-size', mobileNav === 'link' ? '15px' : '16px');
  await expect(firstCard.locator('.compact-room-description')).toHaveCSS('font-size', '13px');
  await expect(firstCard.locator('.compact-room-counts')).toHaveCSS('font-size', '12px');
  await expect(firstCard).toHaveCSS('background-color', 'rgb(12, 14, 18)');
  await expect(page.getByRole('button', { name: 'Join Random' })).toHaveCSS('background-color', 'rgb(138, 166, 204)');
  await expect(page.getByRole('button', { name: 'Join Random' })).toHaveCSS('color', 'rgb(11, 20, 33)');
  if (mobileNav === 'link') await page.setViewportSize({ width: 390, height: 760 });
  const art = page.locator('.junction-card img').first();
  await expect(art).toHaveAttribute('src', '/cities/hyderabad-landmark.webp');
  await art.scrollIntoViewIfNeeded();
  await expect.poll(() => art.evaluate(img => (img as HTMLImageElement).naturalWidth)).toBe(320);
  await page.screenshot({ path: test.info().outputPath('dark-slate-discover.png') });
  await expect(page.locator('.junction-card').first()).toContainText('0 online');
  await expect(page.getByText('Meet new people.', { exact: true })).toBeVisible();
  await expect(nav.getByRole('button', { name: 'Favorites' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Details for Hyderabad Junction' }).click();
  const details = page.getByRole('dialog', { name: 'Hyderabad Junction' });
  await expect(details.getByText('Meet new people.')).toBeVisible();
  await details.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByLabel('Search Junctions').fill('Pune');
  await expect(page.locator('.junction-card')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Join Pune Junction' })).toBeVisible();
  await page.getByRole('button', { name: 'Join Random' }).click();
  const randomEntry = page.getByRole('dialog', { name: 'Choose your guest identity' });
  await expect(randomEntry.getByRole('link', { name: 'Log in or create an account' })).toHaveAttribute('href', '/account?next=%2Fjunction%2Fpune');
  await randomEntry.getByRole('button', { name: 'Close', exact: true }).click();
  if (test.info().project.name === 'desktop') {
    for (const [width, columns] of [[1920, 3], [1440, 3], [1280, 3], [1024, 2], [768, 2], [430, 1], [414, 1],
      [390, 1], [375, 1], [360, 1], [320, 1]]) {
      await page.setViewportSize({ width, height: 720 });
      await expect.poll(() => page.locator('.card-grid').evaluate(grid => getComputedStyle(grid).gridTemplateColumns.split(' ').length)).toBe(columns);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
    await page.setViewportSize({ width: 820, height: 720 });
    await expect(nav).toBeInViewport();
    await page.getByRole('button', { name: 'Collapse sidebar' }).click();
    await expect(nav.getByRole('link', { name: 'Messages' })).toBeVisible();
    await page.getByRole('button', { name: 'Expand sidebar' }).click();
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(await page.evaluate(() => innerWidth));
  await page.locator('.header-actions').getByRole('link', { name: 'Log in' }).click();
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Make yourself at home.' })).toBeVisible();
  if ((page.viewportSize()?.width ?? 1024) < 600) await page.setViewportSize({ width: 320, height: 640 });
  await expect(page.getByLabel('Username')).toHaveAttribute('autocomplete', 'username');
  await expect(page.getByLabel('Confirm password')).toBeVisible();
  await page.getByLabel('Username').fill('sample_guest');
  await page.getByLabel('Password', { exact: true }).fill('example passphrase');
  await page.getByRole('button', { name: 'Show password' }).click();
  await expect(page.getByLabel('Password', { exact: true })).toHaveAttribute('type', 'text');
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(page.getByLabel('Username')).toHaveValue('sample_guest');
  await expect(page.getByLabel('Password', { exact: true })).toHaveValue('');
  await expect(page.getByLabel('Confirm password')).toHaveCount(0);
  await page.getByRole('button', { name: 'Continue as Guest' }).click();
  await expect(page.getByRole('dialog', { name: 'Choose your guest identity' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(await page.evaluate(() => innerWidth));
});

test('custom room preview and private inbox render and work at narrow widths', async ({ page }) => {
  test.skip(process.env.TEST_PRODUCT_UI !== '1', 'Build the app and set TEST_PRODUCT_UI=1 to run this UI fixture.');
  const own = { guestId: '3f366c3d-1111-4333-a54d-54e97a12fe11', nickname: 'Room Owner', avatar: 'moon',
    recentRooms: ['hyderabad'], favoriteRooms: [] as string[] };
  const friend = { guestId: '3f366c3d-2222-4333-a54d-54e97a12fe11', nickname: 'Room Friend', avatar: 'wave' };
  const friendProfile = { ...friend, online: true, bio: 'Here for city conversations', language: 'English', favoriteRooms: [],
    blocked: false, friendship: { id: 'friendship', status: 'accepted', incoming: false } };
  let failFavorite = true;
  await page.route('https://junction.example/**', async route => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/api/v1/auth/refresh') {
      return route.fulfill({ json: { guest: own, accessToken: 'fixture', expiresAt: Date.now() + 600_000 } });
    }
    if (pathname === '/api/v1/junctions') return route.fulfill({ json: { online: 1, rooms: [
      { slug: 'hyderabad', city: 'Hyderabad', name: 'Hyderabad Junction', category: 'Hangout', description: 'City chat',
        online: 1, voice: 0, lastActivityAt: new Date().toISOString(), image: '/cities/hyderabad.svg' },
    ] } });
    if (pathname === '/api/v1/account/profile') {
      if (failFavorite) {
        failFavorite = false;
        return route.fulfill({ status: 409, json: { error: { code: 'TEST_SAVE_ERROR', message: 'Favorite could not be saved.' } } });
      }
      own.favoriteRooms = route.request().postDataJSON().favoriteRooms;
      return route.fulfill({ json: own });
    }
    if (pathname === '/api/v1/custom-rooms/cities') return route.fulfill({ json: [{ slug: 'hyderabad', city: 'Hyderabad' }] });
    if (pathname === '/api/v1/conversations') return route.fulfill({ json: [
      { id: 'dm-example-direct', kind: 'direct', name: friend.nickname, avatar: friend.avatar, members: [own, friend], unread: 2, online: true,
        last: { content: 'Private hello', createdAt: new Date().toISOString() } },
      { id: 'dm-example-group', kind: 'group', name: 'Coffee Group', avatar: 'spark', members: [own, friend], unread: 0, owner: true },
    ] });
    if (pathname === '/api/v1/friends') return route.fulfill({ json: { people: [friendProfile], cursor: null } });
    if (pathname === '/api/v1/users/' + friend.guestId + '/profile') return route.fulfill({ json: friendProfile });
    if (pathname === '/api/v1/friends/requests') return route.fulfill({ json: { people: [], cursor: null, pendingIncoming: 2 } });
    if (pathname === '/api/v1/custom-rooms/mine') return route.fulfill({ json: [
      { slug: 'r-evening', name: 'Evening Chai', visibility: 'public', status: 'active', owner: true, online: 3, voice: 1, capacity: 20 },
    ] });
    const asset = pathname.startsWith('/assets/') || pathname.startsWith('/fonts/') || pathname.startsWith('/cities/') || pathname === '/headphones.webp' || pathname === '/junction.svg'
      ? resolve(output, '.' + pathname) : resolve(output, 'index.html');
    if (!asset.startsWith(output + sep) || pathname.startsWith('/api/') || pathname.startsWith('/socket.io/')) return route.fulfill({ status: 404 });
    return route.fulfill({ body: await readFile(asset), contentType: mime[asset.split('.').at(-1)!] ?? 'application/octet-stream' });
  });
  await page.goto('https://junction.example/');
  if ((page.viewportSize()?.width ?? 1024) < 600) await page.setViewportSize({ width: 320, height: 680 });
  const navigation = page.getByRole('navigation', { name: 'Discovery navigation' });
  const mobile = test.info().project.name === 'mobile';
  const navigationRole = mobile ? 'link' : 'button';
  const sectionRole = mobile ? 'region' : 'dialog';
  await expect(navigation.getByLabel(mobile ? '2 unread messages' : '1 unread conversations')).toBeVisible();
  await expect(navigation.getByLabel('2 pending friend requests')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Recent visits' }).getByRole('link', { name: 'Hyderabad Junction' })).toBeVisible();
  await navigation.getByRole(navigationRole, { name: 'Friends' }).click();
  const friends = page.getByRole(sectionRole, { name: 'Friends' });
  await expect(friends.getByText('Online', { exact: true })).toBeVisible();
  const friendActions = friends.getByLabel('Actions for Room Friend');
  await friendActions.press('Enter');
  await expect(friends.getByRole('button', { name: 'Message', exact: true })).toBeVisible();
  await friends.getByRole('button', { name: 'View profile' }).click();
  const friendDetails = page.getByRole('dialog', { name: 'Room Friend' });
  await expect(friendDetails.getByText(friendProfile.bio)).toBeVisible();
  await friendDetails.getByRole('button', { name: 'Close', exact: true }).click();
  await friends.getByRole('button', { name: 'Close', exact: true }).click();
  const favorite = page.getByRole('button', { name: 'Save favorite Hyderabad Junction' });
  await favorite.click();
  await expect(page.getByText('Favorite could not be saved.')).toBeVisible();
  await favorite.click();
  await expect.poll(() => own.favoriteRooms).toEqual(['hyderabad']);
  await page.getByLabel('Account menu').click();
  await page.getByRole('button', { name: 'Favorites', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Join Hyderabad Junction' })).toBeVisible();
  await navigation.getByRole(navigationRole, { name: 'My Rooms' }).click();
  const ownRooms = page.getByRole(sectionRole, { name: 'My rooms' });
  await expect(ownRooms.getByText('3 online · 1 in voice · 20 seats')).toBeVisible();
  await expect(ownRooms.getByRole('link', { name: 'Manage room' })).toHaveAttribute('href', '/junction/r-evening?manage=1');
  await ownRooms.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Create room' }).click();
  const dialog = page.getByRole('dialog', { name: 'Create room' });
  await expect(dialog.getByRole('group', { name: 'Room details' })).toBeVisible();
  await expect(dialog.getByRole('group', { name: 'Access', exact: true })).toBeVisible();
  await expect(dialog.getByRole('group', { name: 'Personalization' })).toBeAttached();
  await expect(dialog.getByLabel('City', { exact: true })).toHaveValue('hyderabad');
  await dialog.getByLabel('Title').fill('Too Many Words Here');
  await expect(dialog.getByRole('button', { name: 'Create room' })).toBeDisabled();
  await dialog.getByLabel('Title').fill('Evening Chai');
  await dialog.getByLabel('Visibility').selectOption('private');
  await dialog.getByLabel('Capacity').selectOption('20');
  await expect(dialog.getByText('Invite only · 20 seats · General Talk')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Create room' })).toBeEnabled();
  await dialog.getByLabel('Cover image').scrollIntoViewIfNeeded();
  await expect(dialog.getByRole('button', { name: 'Create room' })).toBeInViewport();
  await dialog.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('navigation', { name: 'Discovery navigation' }).getByRole('link', { name: /Messages/ }).click();
  await expect(page.getByRole('heading', { name: 'Messages' })).toBeVisible();
  await expect(page.getByLabel('Account menu')).toHaveCount(1);
  await expect(page.getByText('Private hello')).toBeVisible();
  if (mobile) {
    await expect(navigation.getByRole('link', { name: 'Messages' })).toHaveAttribute('aria-current', 'page');
    await navigation.getByRole('link', { name: 'Friends' }).click();
    await expect(friends).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\/messages$/);
    await page.getByRole('link', { name: /Room Friend/ }).click();
    await expect(navigation).toBeHidden();
    await page.getByRole('link', { name: 'Back to conversations' }).click();
    await expect(navigation).toBeVisible();
  }
  await page.getByRole('button', { name: 'Unread', exact: true }).click();
  await expect(page.getByText('Coffee Group')).toHaveCount(0);
  await page.getByRole('button', { name: 'New group' }).click();
  const group = page.getByRole('dialog', { name: 'New private group' });
  await group.getByLabel('Group name').fill('Weekend Group');
  await group.getByLabel('Room Friend').check();
  await expect(group.getByRole('button', { name: 'Create group' })).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(await page.evaluate(() => innerWidth));
});

test('account settings save profile and appearance, gate alerts, and show recovery controls', async ({ page }) => {
  test.skip(process.env.TEST_PRODUCT_UI !== '1', 'Build the app and set TEST_PRODUCT_UI=1 to run this UI fixture.');
  const guestId = '3f366c3d-1111-4333-a54d-54e97a12fe11';
  const photoId = '3f366c3d-2222-4333-a54d-54e97a12fe11';
  let guest = { guestId, nickname: 'Room Guest', username: 'room_guest', avatar: 'moon', bio: '', photo: undefined as string | undefined,
    profileTheme: 'Moss', coverPreset: undefined as string | undefined, settingsVersion: 0,
    appearance: { mode: 'Dark', accent: 'Sunset', chatBackground: 'Plain', seasonal: false },
    notifications: { friendRequests: true, privateMessages: true, groupMessages: true, junctionActivity: false, sound: false, desktop: false, doNotDisturb: false } };
  const session = { current: true, lastUsedAt: '2026-11-01T10:00:00Z', expiresAt: '2026-11-08T10:00:00Z' };
  const group = { id: 'group-fixture', kind: 'group', name: 'Weekend Group', avatar: 'spark', members: [guest], unread: 0, owner: true };
  const direct = { id: 'direct-fixture', kind: 'direct', name: 'A Friend', avatar: 'wave', members: [guest], unread: 0, owner: false };
  const socket = socketFixture((event, _data, reply) => { if (event === 'room:join') reply([guest]); });
  let uploaded = Buffer.alloc(0);
  let photoBytes = Buffer.alloc(0);
  let feedback = '';
  let synced = 0;
  let failNextSave = true;
  await page.addInitScript(() => {
    if (typeof Notification !== 'undefined') Object.defineProperty(Notification, 'requestPermission', { value: async () => {
      document.documentElement.dataset.permissionRequested = 'true';
      return 'granted';
    } });
  });
  await page.route('https://junction.example/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    if (path === '/socket.io/') return socket.route(route, url);
    if (path === '/api/v1/auth/refresh') return route.fulfill({ json: { guest, accessToken: 'account-fixture', expiresAt: Date.now() + 600_000 } });
    if (path === '/api/v1/auth/session') { synced++; return route.fulfill({ json: guest }); }
    if (path === '/api/v1/account/settings') return route.fulfill({ json: { profile: guest, sessions: [session, { ...session, current: false }] } });
    if (path === '/api/v1/account/profile') {
      if (failNextSave) {
        failNextSave = false;
        return route.fulfill({ status: 503, json: { error: { code: 'TRY_AGAIN', message: 'Retry profile save.' } } });
      }
      guest = { ...guest, ...request.postDataJSON(), settingsVersion: guest.settingsVersion + 1 };
      return route.fulfill({ json: guest });
    }
    if (path === '/api/v1/account/photo/avatar') {
      if (request.method() === 'PUT') uploaded = Buffer.from(request.postDataBuffer() ?? []);
      guest = { ...guest, photo: request.method() === 'PUT' ? photoId : undefined, settingsVersion: guest.settingsVersion + 1 };
      return route.fulfill({ json: guest });
    }
    if (path === '/api/v1/profile-images/' + photoId) return route.fulfill({ body: photoBytes, contentType: 'image/png' });
    if (path === '/api/v1/account/appearance' || path === '/api/v1/account/notifications') {
      const key = path.endsWith('appearance') ? 'appearance' : 'notifications';
      guest = { ...guest, [key]: { ...guest[key], ...request.postDataJSON() }, settingsVersion: guest.settingsVersion + 1 };
      return route.fulfill({ json: guest });
    }
    if (path === '/api/v1/account/feedback') {
      feedback = request.postDataJSON().content;
      return route.fulfill({ status: 201, body: 'null', contentType: 'application/json' });
    }
    if (path === '/api/v1/junctions') return route.fulfill({ json: { online: 1, rooms: [] } });
    if (path === '/api/v1/conversations') return route.fulfill({ json: [group, direct] });
    if (/^\/api\/v1\/junctions\/[^/]+\/messages$/.test(path)) return route.fulfill({ json: { messages: [], generation: 0, nextCursor: null } });
    if (path === '/api/v1/voice/config') return route.fulfill({ json: { mode: 'disabled', iceServers: [], timeoutMs: 8000, bitrate: 20_000 } });
    const asset = path.startsWith('/assets/') || path.startsWith('/fonts/') || path.startsWith('/cities/') || path === '/headphones.webp' || path === '/junction.svg'
      ? resolve(output, '.' + path) : resolve(output, 'index.html');
    if (!asset.startsWith(output + sep) || path.startsWith('/api/')) return route.fulfill({ status: 404 });
    return route.fulfill({ body: await readFile(asset), contentType: mime[asset.split('.').at(-1)!] });
  });
  try {
    if (test.info().project.name === 'mobile') await page.setViewportSize({ width: 320, height: 640 });
    await page.goto('https://junction.example/');
    const open = { click: async () => {
      await page.getByLabel('Account menu', { exact: true }).click();
      await page.getByRole('button', { name: 'Account Settings', exact: true }).click();
    } };
    const dialog = page.getByRole('dialog', { name: 'Account settings' });
    const nav = dialog.getByRole('navigation', { name: 'Account settings sections' });
    const close = dialog.getByRole('button', { name: 'Close account settings' });
    await page.getByLabel('Account menu', { exact: true }).click();
    await page.getByRole('button', { name: 'Appearance', exact: true }).click();
    await expect(dialog.getByRole('heading', { name: 'App appearance' })).toBeVisible();
    await close.click();
    await open.click();
    await expect(dialog).toBeVisible();
    expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await dialog.getByRole('textbox', { name: 'Display name' }).fill('New Display Name');
    await dialog.getByRole('textbox', { name: 'About me' }).fill('Building Junction with friends.');
    await dialog.getByRole('button', { name: 'asha', exact: true }).click();
    await dialog.getByRole('button', { name: 'Berry', exact: true }).click();
    await dialog.getByRole('button', { name: 'Dusk', exact: true }).click();
    await expect(dialog.locator('.personal-card')).toHaveAttribute('data-card-theme', 'Berry');
    await expect(dialog.locator('.personal-card')).toContainText('New Display Name');
    await close.click();
    await dialog.getByRole('button', { name: 'Keep editing' }).click();
    const saveProfile = dialog.getByRole('button', { name: 'Save profile' });
    await saveProfile.click();
    await expect(dialog.getByText('Retry profile save.', { exact: true })).toBeVisible();
    await saveProfile.click();
    await expect(dialog.getByText('Profile saved.', { exact: true })).toBeVisible();
    expect(guest).toMatchObject({ nickname: 'New Display Name', avatar: 'asha', profileTheme: 'Berry', coverPreset: 'Dusk' });

    photoBytes = Buffer.from(await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 12; canvas.height = 10;
      return canvas.toDataURL().split(',')[1];
    }), 'base64');
    await dialog.getByLabel('Profile photo', { exact: true }).setInputFiles({ name: 'small.png', mimeType: 'image/png', buffer: photoBytes });
    await expect(dialog.getByAltText('Cropped profile photo')).toBeVisible();
    await dialog.getByRole('button', { name: 'Save photo' }).click();
    await expect(dialog.getByText('Photo saved.', { exact: true })).toBeVisible();
    expect(uploaded.length).toBe(256 * 256 * 3);
    await dialog.getByRole('button', { name: 'Remove profile photo' }).click();
    await expect(dialog.getByText('Photo removed.', { exact: true })).toBeVisible();

    await nav.getByRole('button', { name: 'Appearance' }).click();
    await expect(dialog.getByRole('button', { name: 'Dark Slate', exact: true })).toHaveAttribute('aria-pressed', 'true');
    for (const name of ['Light Slate', 'Ocean', 'Waves']) await dialog.getByRole('button', { name, exact: true }).click();
    await dialog.getByRole('checkbox', { name: 'Seasonal decorations' }).check();
    await dialog.getByRole('button', { name: 'Save appearance' }).click();
    await expect(page.locator('html')).toHaveCSS('background-color', 'rgb(245, 248, 252)');
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#f5f8fc');
    await expect(page.locator('html')).toHaveAttribute('data-accent', 'Ocean');
    await expect(page.locator('html')).toHaveAttribute('data-seasonal', 'true');
    expect(await page.locator('.hero').evaluate(node => getComputedStyle(node, '::after').content)).not.toBe('none');
    await page.screenshot({ path: test.info().outputPath('light-appearance.png') });
    await dialog.getByRole('button', { name: 'Dark Slate', exact: true }).click();
    await dialog.getByRole('button', { name: 'Save appearance' }).click();
    await expect(page.locator('html')).toHaveCSS('background-color', 'rgb(0, 0, 0)');
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', /^#(?:000|000000)$/);
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('junction-appearance') ?? '{}').mode)).toBe('Dark');

    await nav.getByRole('button', { name: 'Notifications' }).click();
    await expect(page.locator('html')).not.toHaveAttribute('data-permission-requested', 'true');
    const permission = dialog.getByRole('button', { name: 'Allow desktop notifications in this browser' });
    if (await permission.isVisible()) {
      await permission.click();
      await expect(page.locator('html')).toHaveAttribute('data-permission-requested', 'true');
    }
    await dialog.getByRole('checkbox', { name: 'Do Not Disturb' }).check();
    await dialog.getByRole('button', { name: 'Save notifications' }).click();
    await expect(dialog.getByText('Notification preferences saved.', { exact: true })).toBeVisible();

    await nav.getByRole('button', { name: 'Recovery' }).click();
    await expect(dialog.getByText('This session', { exact: true })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Sign out other sessions' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Save new password' })).toBeVisible();
    await dialog.getByRole('button', { name: 'Feedback', exact: true }).click();
    await dialog.getByRole('textbox', { name: 'Feedback' }).fill('Settings feedback test.');
    await dialog.getByRole('button', { name: 'Send feedback' }).click();
    await expect(dialog.getByText('Feedback sent. Thank you.')).toBeVisible();
    expect(feedback).toBe('Settings feedback test.');
    await close.click();
    await expect(dialog).toBeHidden();

    await expect.poll(() => socket.ids().length).toBe(1);
    const [sid] = socket.ids();
    socket.emit(sid, 'notification:message', { id: 'muted-group', kind: 'groupMessages' });
    const previousSync = synced;
    socket.emit(sid, 'account:updated');
    await expect.poll(() => synced).toBeGreaterThan(previousSync);
    await expect(page.getByText('New group message', { exact: true })).toHaveCount(0);
    await open.click();
    await nav.getByRole('button', { name: 'Notifications' }).click();
    await expect(dialog.getByRole('checkbox', { name: 'Do Not Disturb' })).toBeChecked();
    await dialog.getByRole('checkbox', { name: 'Do Not Disturb' }).uncheck();
    await dialog.getByRole('button', { name: 'Save notifications' }).click();
    await expect(dialog.getByText('Notification preferences saved.', { exact: true })).toBeVisible();
    await close.click();
    socket.emit(sid, 'notification:message', { id: 'allowed-direct', kind: 'privateMessages' });
    await expect(page.getByText('New private message', { exact: true })).toHaveCount(0);

    await page.getByRole('navigation', { name: 'Discovery navigation' }).getByRole('link', { name: /Messages/ }).click();
    await page.getByRole('link', { name: /Weekend Group/ }).click();
    await expect(page.locator('.message-list')).toHaveCSS('background-image', /repeating-radial-gradient/);
    if (test.info().project.name === 'mobile') await page.getByRole('link', { name: 'Back to conversations' }).click();
    await page.getByRole('link', { name: /A Friend/ }).click();
    await expect(page.locator('.message-list')).toHaveCSS('background-image', /repeating-radial-gradient/);
  } finally { socket.close(); }
});

test('a stale browser credential clears automatically and guest entry remains available', async ({ page, context }) => {
  test.skip(process.env.TEST_PRODUCT_UI !== '1', 'Build the app and set TEST_PRODUCT_UI=1 to run this UI fixture.');
  await context.addCookies([{ name: 'junction_refresh', value: 'stale-fixture', url: 'https://junction.example', httpOnly: true }]);
  let attempts = 0;
  await page.route('https://junction.example/**', async route => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (pathname === '/api/v1/auth/refresh') {
      if (++attempts === 1) {
        return route.fulfill({ status: 409, json: { error: { code: 'REFRESH_CHANGED', message: 'Another request refreshed this session.' } } });
      }
      return route.fulfill({ status: 401, headers: { 'set-cookie': 'junction_refresh=; Path=/; Max-Age=0; HttpOnly' },
        json: { error: { code: 'SESSION_REQUIRED', message: 'Your guest session has expired.' } } });
    }
    if (pathname === '/api/v1/junctions') return route.fulfill({ json: { rooms: [], online: 0 } });
    if (pathname === '/socket.io/' || pathname.startsWith('/api/')) return route.fulfill({ status: 404 });
    const asset = pathname.startsWith('/assets/') || pathname.startsWith('/fonts/') || pathname.startsWith('/cities/') || pathname === '/headphones.webp' || pathname === '/junction.svg'
      ? resolve(output, '.' + pathname) : resolve(output, 'index.html');
    return route.fulfill({ body: await readFile(asset), contentType: mime[asset.split('.').at(-1)!] });
  });
  await page.goto('https://junction.example');
  await expect.poll(() => attempts).toBe(2);
  await expect.poll(async () => (await context.cookies('https://junction.example')).some(cookie => cookie.name === 'junction_refresh')).toBe(false);
  await expect(page.getByText(/Another request refreshed this session/)).toHaveCount(0);
  await page.locator('.header-actions').getByRole('link', { name: 'Log in' }).click();
  await page.getByRole('button', { name: 'Continue as Guest' }).click();
  await expect(page.getByRole('dialog', { name: 'Choose your guest identity' })).toBeVisible();
});
