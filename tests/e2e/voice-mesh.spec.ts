import { expect, test, type Browser, type Page, type TestInfo } from '@playwright/test';
import { build } from 'vite';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ServerEvents, VoiceSnapshot } from '@junction/shared';
import { createVoice } from '../../apps/api/src/voice';
import type { MeshState, VoiceMesh } from '../../apps/web/src/webrtc';

declare global {
  interface Window {
    VoiceMeshFixture: { VoiceMesh: typeof VoiceMesh };
    voice: VoiceMesh;
    voiceState: MeshState;
    voiceCaptureCount: number;
    meshDispatch: (event: string, data: unknown) => Promise<unknown>;
  }
}

type SignalInput = Parameters<ReturnType<typeof createVoice>['signal']>[1];
type Relay = Parameters<ServerEvents['webrtc:signal']>[0];

test('real browser audio across a four-person mesh and a fifth guest in another space', async ({ browser }, info) => {
  test.skip(process.env.TEST_WEBRTC_MESH !== '1', 'Enable the browser mesh test with TEST_WEBRTC_MESH=1.');
  test.setTimeout(75_000);
  await exerciseMesh(browser, info, false);
});

test('screen video and separate audio reach an independent late-joining browser client', async ({ browser }, info) => {
  test.skip(process.env.TEST_SCREEN_SHARE !== '1', 'Enable the screen RTP test with TEST_SCREEN_SHARE=1.');
  test.setTimeout(65_000);
  await exerciseMesh(browser, info, true);
});

async function exerciseMesh(browser: Browser, info: TestInfo, screen: boolean) {
  const folder = await mkdtemp(join(tmpdir(), 'junction-mesh-'));
  const pages = new Map<string, Page>();
  const contexts: Awaited<ReturnType<typeof browser.newContext>>[] = [];
  const deliveries = new Map<string, Promise<void>>();
  const deliver = (id: string, event: { snapshot: VoiceSnapshot } | { signal: Relay }) => {
    const page = pages.get(id);
    if (!page) return;
    const queued = (deliveries.get(id) ?? Promise.resolve()).then(async () => {
      await page.evaluate(data => {
        if ('snapshot' in data) window.voice.reconcile(data.snapshot);
        else window.voice.receive(data.signal);
      }, event);
    });
    deliveries.set(id, queued);
    void queued.catch(() => {});
  };
  const voice = createVoice({ peers: 4, spaces: 2, total: 8, timeoutMs: 20_000 }, {
    snapshot: (id, snapshot) => deliver(id, { snapshot }), revoked: () => {},
  });
  const started = performance.now();
  try {
    const bundle = await build({ configFile: false, logLevel: 'silent', define: { 'process.env.NODE_ENV': '"production"' },
      build: { write: false, lib: {
        entry: 'apps/web/src/webrtc.ts', formats: ['iife'], name: 'VoiceMeshFixture',
      } },
    });
    if (!Array.isArray(bundle)) throw Error('Expected a browser bundle.');
    const script = bundle[0].output.find(chunk => chunk.type === 'chunk');
    if (!script || script.type !== 'chunk') throw Error('Browser bundle had no script.');
    const code = script.code;
    await writeFile(join(folder, 'index.html'), '<title>Junction voice test</title><button>Microphone</button><button id="share">Share test canvas</button>');
    async function guest(index: number) {
      const id = 'socket-' + index;
      const { viewport, isMobile, hasTouch } = info.project.use;
      const context = await browser.newContext({ viewport, isMobile, hasTouch });
      contexts.push(context);
      const page = await context.newPage();
      await page.exposeFunction('meshDispatch', (event: string, data: SignalInput & { on?: boolean; shareId: string; audio: boolean }) => {
        try {
          if (event === 'webrtc:signal') {
            const delivery = voice.signal(id, data);
            if (delivery) deliver(delivery.socketId, { signal: delivery.event });
          }
          if (event === 'webrtc:mic') voice.update(id, data.peerId, { microphone: data.on });
          if (event === 'screen:request') return { ok: true, data: voice.requestScreen(id, data.peerId) };
          if (event === 'screen:started') voice.startScreen(id, data.peerId, data.shareId, data.audio);
          if (event === 'screen:stopped') voice.stopScreen(id, data.peerId, data.shareId);
          return { ok: true, data: null };
        } catch (failure) {
          return { ok: false, error: { code: 'FAILED', message: failure instanceof Error ? failure.message : 'Request failed' } };
        }
      });
      await page.goto(pathToFileURL(join(folder, 'index.html')).href);
      await page.addScriptTag({ content: code });
      const reservation = voice.join(id, 'hyderabad', { guestId: randomUUID(), nickname: 'Peer ' + index, avatar: 'moon' }, () => false, undefined, screen);
      await page.evaluate(({ ownPeerId, space, screen }) => {
        const events: string[] = [];
        const Native = window.RTCPeerConnection;
        window.RTCPeerConnection = class extends Native {
          constructor(config?: RTCConfiguration) {
            super(config);
            this.addEventListener('icecandidateerror', event => events.push('ICE error ' + event.errorCode));
            this.addEventListener('iceconnectionstatechange', () => events.push('ICE ' + this.iceConnectionState));
            this.addEventListener('icecandidate', event => events.push(event.candidate?.type ?? 'gathering ended'));
            this.addEventListener('signalingstatechange', () => events.push(this.signalingState));
            this.addEventListener('track', () => events.push('track'));
          }
        };
        setInterval(() => { document.body.dataset.peerEvents = events.join(', '); }, 500);
        const getMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        window.voiceCaptureCount = 0;
        navigator.mediaDevices.getUserMedia = constraints => {
          window.voiceCaptureCount++;
          return getMedia(constraints);
        };
        const socket = { connected: true, timeout: () => ({ emitWithAck: window.meshDispatch }) };
        window.voice = new window.VoiceMeshFixture.VoiceMesh(socket as never, ownPeerId,
          { mode: 'all', iceServers: [], timeoutMs: 15_000, bitrate: 20000 },
          state => { window.voiceState = state; }, message => { document.body.dataset.error = message; }, space);
        document.querySelector('button')!.onclick = () => {
          void window.voice.toggleMic().catch(error => { document.body.dataset.error = error.message; });
        };
        if (screen) {
          // Replace only the picker boundary with a reproducible video and audio source. RTP is real.
          navigator.mediaDevices.getDisplayMedia = async options => {
            const canvas = document.createElement('canvas');
            canvas.width = 640;
            canvas.height = 360;
            const context = canvas.getContext('2d')!;
            const paint = () => { context.fillStyle = '#dc5629'; context.fillRect(0, 0, 640, 360); };
            paint();
            setInterval(paint, 65);
            const media = canvas.captureStream(10);
            if (options?.audio) {
              const audio = new AudioContext();
              const tone = audio.createOscillator();
              const output = audio.createMediaStreamDestination();
              tone.connect(output);
              tone.start();
              await audio.resume();
              media.addTrack(output.stream.getAudioTracks()[0]);
            }
            return media;
          };
          document.querySelector<HTMLButtonElement>('#share')!.onclick = () => {
            void window.voice.startScreen('low', true).catch(error => { document.body.dataset.error = error.message; });
          };
        }
      }, { ...reservation, screen });
      pages.set(id, page);
      voice.ready(id, reservation.ownPeerId);
      expect(await page.evaluate(() => window.voiceCaptureCount)).toBe(0);
      return page;
    }
    const states: { participants: number; elapsedMs: number }[] = [];
    const roster = [await guest(0)];
    if (screen) {
      const presenter = roster[0];
      await presenter.getByRole('button', { name: 'Share test canvas' }).click();
      await presenter.waitForFunction(() => !!window.voiceState?.capture.video && window.voiceState.capture.audio);
      expect(await presenter.evaluate(() => window.voiceCaptureCount)).toBe(0);
      console.log('Screen presenter confirmed independent video and display audio before the viewer joined.');
      const viewer = await guest(1);
      await viewer.waitForFunction(() => window.voiceState?.connection === 'Connected' &&
        !!window.voiceState.screen?.video && !!window.voiceState.screen.audio && !window.voiceState.screen.audio.muted,
      null, { timeout: 18_000 });
      await viewer.evaluate(() => {
        const video = document.createElement('video');
        video.muted = true;
        video.autoplay = true;
        video.srcObject = new MediaStream([window.voiceState.screen!.video!]);
        document.body.append(video);
      });
      await viewer.waitForFunction(() => (document.querySelector('video')?.videoWidth ?? 0) >= 320);
      await presenter.getByRole('button', { name: 'Microphone' }).click();
      await viewer.waitForFunction(() => window.voiceState.people.some(person => person.microphone) && window.voiceState.screen?.audioActive);
      await presenter.evaluate(() => window.voice.stopScreen());
      await viewer.waitForFunction(() => window.voiceState.screen === undefined && window.voiceState.people.some(person => person.microphone));
      return;
    }
    for (let i = 1; i < 4; i++) {
      const time = performance.now();
      roster.push(await guest(i));
      await Promise.all(roster.map(page => page.waitForFunction(count => {
        const state = window.voiceState;
        return state?.connection === 'Connected' && state.people.length === count;
      }, i, { timeout: 18_000 })));
      states.push({ participants: i + 1, elapsedMs: Math.round(performance.now() - time) });
    }
    const fifth = await guest(4);
    await fifth.waitForFunction(() => window.voiceState?.space === 2 && !window.voiceState.people.length);
    for (const page of [...roster, fifth]) expect(await page.evaluate(() => window.voiceCaptureCount)).toBe(0);
    await Promise.all(roster.slice(0, 2).map(page => page.getByRole('button', { name: 'Microphone' }).click()));
    await roster[2].waitForFunction(() => window.voiceState.people.filter(person => person.speaking).length >= 2);
    await Promise.all(roster.map(page => page.waitForFunction(() => window.voiceState.metrics.receivedPackets > 0)));
    const first = await Promise.all(roster.map(page => page.evaluate(() => window.voiceState.metrics)));
    const sampledAt = performance.now();
    await roster[2].waitForFunction(before => window.voiceState.metrics.receivedBytes > before, first[2].receivedBytes);
    const second = await Promise.all(roster.map(page => page.evaluate(() => window.voiceState.metrics)));
    const seconds = (performance.now() - sampledAt) / 1000;
    const measurements = second.map((metric, index) => ({
      ...metric,
      sentKbps: (metric.sentBytes - first[index].sentBytes) * 8 / seconds / 1000,
      receivedKbps: (metric.receivedBytes - first[index].receivedBytes) * 8 / seconds / 1000,
    }));
    await roster[0].getByRole('button', { name: 'Microphone' }).click();
    await roster[2].waitForFunction(() => window.voiceState.people.some(person => person.nickname === 'Peer 0' && !person.microphone));
    await roster[1].evaluate(() => window.voice.close());
    voice.remove('socket-1');
    pages.delete('socket-1');
    await roster[0].waitForFunction(() => window.voiceState.people.length === 2);
    const reconnectStarted = performance.now();
    const rejoined = await guest(1);
    await rejoined.waitForFunction(() => window.voiceState?.connection === 'Connected' && window.voiceState.people.length === 3);
    expect(await rejoined.evaluate(() => window.voiceCaptureCount)).toBe(0);
    const result = { states, measurements, seconds, rejoinMs: Math.round(performance.now() - reconnectStarted),
      testElapsedMs: Math.round(performance.now() - started) };
    console.log('Junction mesh observations', JSON.stringify(result));
    await info.attach('mesh-observations', { body: JSON.stringify(result, null, 2), contentType: 'application/json' });
  } catch (error) {
    for (const [id, page] of pages) {
      console.log(id, await page.evaluate(() => ({
        connection: window.voiceState?.connection, peers: window.voiceState?.people.map(peer => peer.connection),
        error: document.body.dataset.error, events: document.body.dataset.peerEvents,
      })).catch(() => null));
    }
    throw error;
  } finally {
    for (const [id, page] of pages) {
      await page.evaluate(() => window.voice?.close()).catch(() => {});
      pages.delete(id);
      voice.remove(id);
    }
    await Promise.allSettled(contexts.map(context => context.close()));
    await rm(folder, { recursive: true, force: true });
  }
}
