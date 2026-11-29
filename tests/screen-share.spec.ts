import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { createVoice, validVoiceMedia } from '../apps/api/src/voice.js';
import { ScreenCapture } from '../apps/web/src/screen-capture';
import type { ChatSocket } from '../apps/web/src/chat';

const person = () => ({ guestId: randomUUID(), nickname: 'Guest', avatar: 'moon' as const });
function room(limits = 4) {
  const snapshot = vi.fn();
  const server = createVoice({ peers: limits, spaces: 3, total: 20, timeoutMs: 2000 }, { snapshot, revoked: vi.fn() });
  const add = (id: string, options: { ready?: boolean; screen?: boolean; blocked?: string[] } = {}) => {
    const guest = person();
    const value = server.join(id, 'delhi', guest, target => !!options.blocked?.includes(target), undefined, options.screen ?? true);
    return { guest, info: options.ready === false ? value : server.ready(id, value.ownPeerId) };
  };
  return { server, snapshot, add };
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('reserves one share per voice space, restricts it to the socket, and synchronizes active state with late peers', () => {
  const { server, snapshot, add } = room(3);
  const { info: a } = add('a');
  const { info: b } = add('b');
  const grant = server.requestScreen('a', a.ownPeerId);
  expect(() => server.requestScreen('b', b.ownPeerId)).toThrow(/already sharing/);
  expect(() => server.startScreen('b', a.ownPeerId, grant.shareId, true)).toThrow();
  expect(snapshot.mock.calls.every(([, state]) => !state.screen)).toBe(true);
  server.startScreen('a', a.ownPeerId, grant.shareId, true);
  const { info: c } = add('c');
  expect(c.screen).toEqual({ ...grant, peerId: a.ownPeerId, audio: true });
  const { info: d } = add('d');
  expect(d.space).not.toBe(a.space);
  expect(d.screen).toBeUndefined();
  expect(server.requestScreen('d', d.ownPeerId)).toHaveProperty('shareId');
  server.stopScreen('a', a.ownPeerId, randomUUID());
  expect(() => server.requestScreen('b', b.ownPeerId)).toThrow();
  server.remove('a');
  expect(snapshot.mock.calls.filter(([id]) => id === 'b').at(-1)?.[1].screen).toBeUndefined();
  expect(server.requestScreen('b', b.ownPeerId)).toHaveProperty('shareId');
});

it('hides share metadata after blocking and expires an abandoned picker without granting unready clients access', () => {
  vi.useFakeTimers();
  const { server, snapshot, add } = room();
  const a = add('a');
  const b = add('b');
  const pending = add('pending', { ready: false });
  const legacy = add('legacy', { screen: false });
  expect(() => server.requestScreen('pending', pending.info.ownPeerId)).toThrow();
  expect(() => server.requestScreen('legacy', legacy.info.ownPeerId)).toThrow();
  const first = server.requestScreen('a', a.info.ownPeerId);
  vi.advanceTimersByTime(90_000);
  expect(() => server.startScreen('a', a.info.ownPeerId, first.shareId, false)).toThrow(/expired/);
  const second = server.requestScreen('a', a.info.ownPeerId);
  server.startScreen('a', a.info.ownPeerId, second.shareId, false);
  server.block(a.guest.guestId, b.guest.guestId);
  expect(snapshot.mock.calls.filter(([id]) => id === 'b' || id === 'legacy').slice(-2)
    .every(([, value]) => !value.screen)).toBe(true);
});

it('keeps legacy voice SDP and limits the expanded layout to microphone, screen video and separate screen audio', () => {
  const mic = 'm=audio 9 UDP/TLS/RTP/SAVPF 111';
  const video = 'm=video 9 UDP/TLS/RTP/SAVPF 96';
  expect(validVoiceMedia(mic, false)).toBe(true);
  expect(validVoiceMedia([mic, video, mic].join('\r\n'), true)).toBe(true);
  expect(validVoiceMedia([mic, video, mic].join('\r\n'), false)).toBe(false);
  expect(validVoiceMedia([mic, video, mic, video].join('\r\n'), true)).toBe(false);
  expect(validVoiceMedia('m=application 9 UDP/DTLS/SCTP webrtc-datachannel', true)).toBe(false);
});

class Track extends EventTarget {
  readyState = 'live';
  contentHint = '';
  stop = vi.fn(() => { this.readyState = 'ended'; });
}
const display = (video: Track, audio?: Track) => ({
  getVideoTracks: () => [video], getAudioTracks: () => audio ? [audio] : [], getTracks: () => audio ? [video, audio] : [video],
}) as unknown as MediaStream;
function browser(capture: (options: DisplayMediaStreamOptions) => Promise<MediaStream>,
  ack = vi.fn(async (_event: string, _input?: object) => ({ ok: true, data: { shareId: 'grant' } }))) {
  vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia: capture } });
  const socket = { connected: true, timeout: () => ({ emitWithAck: ack }) } as unknown as ChatSocket;
  return { sharing: new ScreenCapture(socket, 'peer', vi.fn(), vi.fn()), ack };
}

it('opens the picker immediately, uses actual display audio and releases both tracks after native Stop Sharing', async () => {
  const video = new Track();
  const audio = new Track();
  const native = vi.fn(async (_options: DisplayMediaStreamOptions) => display(video, audio));
  const { sharing, ack } = browser(native);
  await sharing.start('low', true);
  expect(native).toHaveBeenCalledWith(expect.objectContaining({ audio: true, video: expect.objectContaining({ height: { ideal: 480, max: 480 } }) }));
  expect(sharing.view).toMatchObject({ pending: false, video, audio: true });
  expect(ack).toHaveBeenCalledWith('screen:started', { peerId: 'peer', shareId: 'grant', audio: true });
  video.dispatchEvent(new Event('ended'));
  expect(video.stop).toHaveBeenCalledOnce();
  expect(audio.stop).toHaveBeenCalledOnce();
  expect(ack).toHaveBeenCalledWith('screen:stopped', { peerId: 'peer', shareId: 'grant' });
  expect(sharing.view.video).toBeUndefined();
});

it('handles picker cancellation, omitted audio, and a display selected after leaving', async () => {
  const cancelled = browser(async () => { throw new DOMException('Cancelled', 'NotAllowedError'); });
  await expect(cancelled.sharing.start('standard', false)).resolves.toBeUndefined();
  expect(cancelled.ack.mock.calls.some(([event]) => event === 'screen:started')).toBe(false);
  const native = new Track();
  const videoOnly = browser(async () => display(native));
  await videoOnly.sharing.start('standard', true);
  expect(videoOnly.sharing.view).toMatchObject({ video: native, audio: false, requestedAudio: true });
  let giveDisplay!: (stream: MediaStream) => void;
  const delayed = browser(() => new Promise(resolve => { giveDisplay = resolve; }));
  const start = delayed.sharing.start('standard', false);
  delayed.sharing.stop();
  const late = new Track();
  giveDisplay(display(late));
  await start;
  expect(late.stop).toHaveBeenCalledOnce();
  expect(delayed.ack.mock.calls.some(([event]) => event === 'screen:started')).toBe(false);
});
