import { expect, test, type Page } from '@playwright/test';

test.skip(!process.env.TEST_WEB_URL, 'Set TEST_WEB_URL to a running deployment or local stack.');

async function join(page: Page, name: string) {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Explore Rooms.' })).toBeVisible();
  await expect(page.locator('.junction-card')).toHaveCount(8);
  await page.getByRole('button', { name: 'Join Hyderabad Junction' }).click();
  await page.getByLabel('Nickname').fill(name);
  await page.getByRole('button', { name: 'moon' }).click();
  await page.getByRole('button', { name: 'Continue to Junction' }).click();
  await expect(page.getByRole('heading', { name: 'Hyderabad Junction' })).toBeVisible();
  await expect(page.locator('.room-chat')).toBeAttached();
}

async function openChat(page: Page) {
  const toggle = page.getByRole('button', { name: 'Chat', exact: true });
  if (await toggle.isVisible() && await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
}

async function closeChat(page: Page) {
  const close = page.getByRole('button', { name: 'Close chat' });
  if (await close.isVisible()) await close.click();
}

async function expectOnline(page: Page, count: number) {
  await page.getByRole('button', { name: 'Room information' }).click();
  const info = page.getByRole('dialog', { name: 'Room information' });
  await expect(info.getByText(count + ' online', { exact: true })).toBeVisible();
  await info.getByRole('button', { name: 'Close', exact: true }).click();
}

test('two guest contexts exchange chat and recover after reload', async ({ page, browser }) => {
  const second = await browser.newContext({ baseURL: process.env.TEST_WEB_URL, viewport: page.viewportSize() ?? undefined });
  try {
    const peer = await second.newPage();
    await join(page, 'First Guest');
    await join(peer, 'Second Guest');
    await page.getByRole('button', { name: 'Room information' }).click();
    await expect(page.getByRole('dialog', { name: 'Room information' }).getByText('2 online', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'View profile for Second Guest' }).click();
    await page.getByRole('button', { name: 'Add friend' }).click();
    await expect(page.getByText('Request sent', { exact: true })).toBeVisible();
    await peer.getByLabel('Room actions', { exact: true }).click();
    await peer.getByRole('button', { name: 'Friends', exact: true }).click();
    const friendsDialog = peer.getByRole('dialog', { name: 'Friends' });
    await friendsDialog.getByRole('button', { name: 'Requests', exact: true }).click();
    await friendsDialog.getByRole('button', { name: 'Accept', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Remove friend', exact: true })).toBeVisible();
    await friendsDialog.getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();
    await openChat(page);
    await openChat(peer);
    const text = 'Hello Junction ' + Date.now();
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill(text);
    await page.getByRole('button', { name: 'Send message' }).click();
    await expect(peer.getByText(text, { exact: true })).toBeVisible();
    const source = (tab: Page) => tab.locator('.message').filter({ has: tab.getByText(text, { exact: true }) });
    await source(peer).getByLabel('Message actions', { exact: true }).click();
    await source(peer).getByRole('button', { name: 'Choose reaction 👍' }).click();
    await expect(source(page).getByRole('button', { name: 'React 👍' })).toHaveText('👍 1');
    await source(peer).getByLabel('Message actions', { exact: true }).click();
    await source(peer).getByRole('button', { name: 'Reply to First Guest' }).click();
    const reply = 'Reply ' + Date.now();
    await peer.getByRole('textbox', { name: 'Message', exact: true }).fill(reply);
    await peer.getByRole('button', { name: 'Send message' }).click();
    const receivedReply = page.locator('.message').filter({ has: page.getByText(reply, { exact: true }) });
    await expect(receivedReply.locator('blockquote')).toContainText(text);
    await peer.reload();
    await expect(peer.locator('.room-chat')).toBeAttached();
    await openChat(peer);
    await expect(peer.getByText(text, { exact: true })).toBeVisible();
    await expect(source(peer).getByRole('button', { name: 'React 👍' })).toHaveAttribute('aria-pressed', 'true');
    await closeChat(peer);
    await closeChat(page);
    await expectOnline(peer, 2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await peer.getByRole('button', { name: 'Leave Junction' }).click();
    await expect(peer).toHaveURL(/\/$/);
    await expectOnline(page, 1);
    await peer.getByRole('button', { name: 'Join Hyderabad Junction' }).click();
    await expectOnline(page, 2);
  } finally { await second.close(); }
});

test('WebRTC connects and publishes only on request', async ({ page, browser }) => {
  test.skip(process.env.TEST_WEBRTC !== '1', 'Enable against a running app with WebRTC direct mode.');
  test.setTimeout(60_000);
  const second = await browser.newContext({ baseURL: process.env.TEST_WEB_URL, viewport: page.viewportSize() ?? undefined });
  try {
    const peer = await second.newPage();
    for (const tab of [page, peer]) {
      await tab.addInitScript(() => {
        const track = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'srcObject');
        if (track?.set) Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', { ...track, set(value) {
          if (value instanceof MediaStream && value.getAudioTracks().length) document.documentElement.dataset.remoteAudio = 'true';
          track.set!.call(this, value);
        } });
        const devices = navigator.mediaDevices;
        if (!devices) return;
        const capture = devices.getUserMedia.bind(devices);
        devices.getUserMedia = constraints => {
          if (constraints?.audio) document.documentElement.dataset.micRequested = 'true';
          return capture(constraints);
        };
      });
    }
    await join(page, 'Voice First');
    await expect(page.getByText(/can reveal your public IP address/)).toBeVisible();
    await expect(page.locator('.voice-people')).toHaveCount(0);
    await page.getByRole('button', { name: 'Accept and enable voice' }).click();
    await expect(page.getByText('1 in voice', { exact: true })).toBeVisible();
    await expect(page.getByLabel('Playback volume')).toBeHidden();
    const voiceSettings = page.getByLabel('Voice settings', { exact: true });
    await voiceSettings.click();
    await expect(page.getByLabel('Playback volume')).toBeVisible();
    await page.getByLabel('Voice quality').selectOption('saver');
    await page.getByLabel('Voice quality').press('Escape');
    await expect(voiceSettings).toBeFocused();
    await join(peer, 'Voice Second');
    await peer.getByRole('button', { name: 'Accept and enable voice' }).click();
    const people = (tab: Page) => tab.locator('.voice-people');
    await expect(people(page).getByText('Voice Second', { exact: true })).toBeVisible();
    await expect(people(peer).getByText('Voice First', { exact: true })).toBeVisible();
    await expect(people(peer).getByText('connected', { exact: true })).toBeVisible();
    await expect(people(page).getByLabel('Microphone off', { exact: true })).toHaveCount(2);
    await expect(people(peer).getByLabel('Microphone off', { exact: true })).toHaveCount(2);
    for (const tab of [page, peer]) {
      expect(await tab.locator('html').getAttribute('data-mic-requested')).toBeNull();
    }
    await page.getByRole('button', { name: 'Raise hand' }).click();
    await expect(people(peer).getByLabel('Hand raised', { exact: true })).toHaveCount(1);
    await page.getByRole('button', { name: 'Lower hand' }).click();
    await expect(people(peer).getByLabel('Hand raised', { exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Unmute microphone' }).click();
    await expect(people(peer).getByLabel('Microphone on', { exact: true })).toHaveCount(1);
    await expect(page.locator('html')).toHaveAttribute('data-mic-requested', 'true');
    await expect(peer.locator('html')).toHaveAttribute('data-remote-audio', 'true');
    await peer.getByRole('button', { name: 'Unmute microphone' }).click();
    await expect(people(page).getByLabel('Microphone on', { exact: true })).toHaveCount(2);
    await page.getByRole('link', { name: 'Back to Discover' }).click();
    const mini = page.getByRole('region', { name: 'Active Junction voice' });
    await expect(mini.getByText('Connected · In voice', { exact: true })).toBeVisible();
    await expect(people(peer).getByLabel('Microphone on', { exact: true })).toHaveCount(2);
    await mini.getByRole('button', { name: 'Mute microphone' }).click();
    await expect(people(peer).getByLabel('Microphone off', { exact: true })).toHaveCount(1);
    await mini.getByRole('link', { name: 'Reopen Hyderabad Junction' }).click();
    await expect(mini).toHaveCount(0);
    await expect(people(page).getByLabel('Microphone off', { exact: true })).toHaveCount(1);
    await peer.getByRole('button', { name: 'Leave voice', exact: true }).click();
    await expect(people(page).getByText('Voice Second', { exact: true })).toHaveCount(0);
    const text = 'Still in text chat ' + Date.now();
    await openChat(peer);
    await openChat(page);
    await peer.getByRole('textbox', { name: 'Message', exact: true }).fill(text);
    await peer.getByRole('button', { name: 'Send message' }).click();
    await expect(page.getByText(text, { exact: true })).toBeVisible();
    await closeChat(peer);
    await closeChat(page);
    await peer.getByRole('button', { name: 'Rejoin Voice' }).click();
    await expect(people(page).getByText('Voice Second', { exact: true })).toBeVisible();
    await expect(peer.getByRole('button', { name: 'Unmute microphone' })).toBeEnabled();
    for (const tab of [page, peer]) {
      await tab.getByLabel('Room actions', { exact: true }).click();
      await tab.getByRole('button', { name: 'Find a private voice match' }).click();
    }
    await page.getByRole('button', { name: 'Accept match' }).click();
    await expect(page.getByText('Waiting for Voice Second')).toBeVisible();
    await peer.getByRole('button', { name: 'Accept match' }).click();
    for (const tab of [page, peer]) {
      await expect(tab.getByRole('heading', { name: 'Private match' })).toBeVisible();
      await expect(people(tab).getByText('connected', { exact: true })).toBeVisible();
      await expect(people(tab).getByLabel('Microphone off', { exact: true })).toHaveCount(2);
    }
    await peer.getByRole('button', { name: 'End match' }).click();
    await expect(page.getByRole('heading', { name: 'Voice lounge' })).toBeVisible();
    await expect(people(page).getByText('Voice Second', { exact: true })).toBeVisible();
  } finally { await second.close(); }
});

test('keeps a real server voice reservation while browsing and supports room creation', async ({ page }) => {
  test.skip(process.env.TEST_WEBRTC !== '1', 'Enable against a running app with WebRTC direct mode.');
  test.setTimeout(45_000);
  await join(page, 'Browsing Guest');
  await page.getByRole('button', { name: 'Accept and enable voice' }).click();
  await expect(page.getByText('1 in voice', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Unmute microphone' }).click();
  await expect(page.getByLabel('Microphone on', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Back to Discover' }).click();
  const mini = page.getByRole('region', { name: 'Active Junction voice' });
  await expect(mini.getByText('Listening · In voice', { exact: true })).toBeVisible();
  const hyderabad = page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Details for Hyderabad Junction' }) });
  await expect(hyderabad.getByText('1 in voice', { exact: true })).toBeVisible();
  await mini.getByRole('button', { name: 'Mute microphone' }).click();
  await mini.getByRole('link', { name: 'Reopen Hyderabad Junction' }).click();
  await expect(page.getByLabel('Microphone off', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Back to Discover' }).click();
  await mini.getByRole('button', { name: 'Leave voice', exact: true }).click();
  await expect(mini).toHaveCount(0);
  await expect(hyderabad.getByText('0 in voice', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Create Room', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'Create room' });
  await form.getByLabel('Title').fill('Quiet Corner');
  await form.getByRole('button', { name: 'Create room', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Quiet Corner' })).toBeVisible();
  await expect(page).toHaveURL(/\/junction\/r-/);
  await page.getByRole('button', { name: 'Leave Junction', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Explore Rooms.' })).toBeVisible();
  await page.getByRole('button', { name: 'Join Random', exact: true }).click();
  await expect(page).toHaveURL(/\/junction\//);
  await expect(page.getByRole('heading', { name: 'Voice lounge' })).toBeVisible();
});
