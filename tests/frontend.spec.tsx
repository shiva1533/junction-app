// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { JunctionCard, Notice, ProfileDialog, Skeleton } from '../apps/web/src/ui';
import { junctionArtwork } from '../apps/web/src/junction-artwork';
import RoomVoice from '../apps/web/src/room-voice';
import { identity } from '../apps/web/src/api';
import type { ChatSocket } from '../apps/web/src/chat';
import { VoiceMesh } from '../apps/web/src/webrtc';
import { ScreenStage } from '../apps/web/src/screen-stage';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  identity.setState({ session: null });
});

it('renders the active screen with separate playback and optional theater and chat controls', async () => {
  const makeStream = vi.fn(function (tracks: unknown[]) { return { tracks }; });
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.stubGlobal('MediaStream', makeStream);
  const video = { kind: 'video' } as MediaStreamTrack;
  const audio = { kind: 'audio' } as MediaStreamTrack;
  const { container } = render(<ScreenStage rate={123} stop={() => {}} screen={{
    id: 'screen', sharer: { peerId: 'media', guestId: 'remote', nickname: 'Remote Guest', avatar: 'moon', microphone: false, hand: false },
    video, audio, audioActive: true, local: false,
  }}/>);
  expect(screen.getByText('Remote Guest is sharing')).toBeTruthy();
  expect(makeStream).toHaveBeenCalledWith([video]);
  expect(makeStream).toHaveBeenCalledWith([audio]);
  expect(play).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Play shared audio' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Mute shared audio' }));
  expect(play).toHaveBeenCalledOnce();
  expect(pause).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Theater' }));
  expect(container.querySelector('.screen-theater')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Hide chat' }));
  expect(screen.getByRole('button', { name: 'Show chat' }).getAttribute('aria-expanded')).toBe('false');
});
HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };

it('upgrades seeded city thumbnails and preserves custom room covers', () => {
  expect(junctionArtwork('/cities/hyderabad.svg')).toBe('/cities/hyderabad-landmark.webp');
  expect(junctionArtwork('/cities/mumbai.svg')).toBe('/cities/mumbai-landmark.webp');
  expect(junctionArtwork('/api/v1/custom-rooms/r-example/cover')).toBe('/api/v1/custom-rooms/r-example/cover');
});

it('renders real zero counts and a functional room entry button', () => {
  const join = vi.fn();
  const details = vi.fn();
  render(<JunctionCard room={{ slug: 'hyderabad', name: 'Hyderabad Junction', city: 'Hyderabad', category: 'Hangout',
    description: 'Meet new people.', image: '/cities/hyderabad.svg', online: 0, voice: 0, lastActivityAt: null }} join={join} details={details}/>);
  expect(screen.getByText('0 online')).toBeTruthy();
  expect(screen.queryByText('Live')).toBeNull();
  expect(screen.getByText('Meet new people.')).toBeTruthy();
  expect(screen.getByText('0 in voice')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Details for Hyderabad Junction' }));
  expect(details).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Join Hyderabad Junction' }));
  expect(join).toHaveBeenCalledOnce();
});

it('offers guest nickname and avatar customization', () => {
  render(<ProfileDialog close={() => {}} complete={() => {}}/>);
  fireEvent.change(screen.getByLabelText('Nickname'), { target: { value: 'New guest' } });
  fireEvent.click(screen.getByRole('button', { name: 'moon' }));
  expect((screen.getByLabelText('Nickname') as HTMLInputElement).value).toBe('New guest');
  expect(screen.getByRole('button', { name: 'moon' }).getAttribute('aria-pressed')).toBe('true');
});

it('labels loading, errors and retry', () => {
  const retry = vi.fn();
  render(<><Skeleton/><Notice text="Backend unavailable" retry={retry}/></>);
  expect(screen.getByRole('status', { name: 'Loading Junctions' })).toBeTruthy();
  expect(screen.getByRole('alert').textContent).toContain('Backend unavailable');
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(retry).toHaveBeenCalledOnce();
});

it('keeps microphone disabled while disconnected', () => {
  render(<RoomVoice roomId="hyderabad" socket={null} guest={{ guestId: 'local', nickname: 'Local', avatar: 'moon' }} openProfile={() => {}}/>);
  expect((screen.getByRole('button', { name: 'Unmute microphone' }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: 'Raise hand' }) as HTMLButtonElement).disabled).toBe(true);
});

it('discloses direct peer IP exposure before signaling, then joins with the microphone off', async () => {
  const guest = { guestId: 'local', nickname: 'Local Guest', avatar: 'moon' as const };
  identity.setState({ session: { guest, accessToken: 'test', expiresAt: Date.now() + 60_000 } });
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ mode: 'all', iceServers: [], timeoutMs: 15000, bitrate: 20000 })));
  vi.stubGlobal('RTCPeerConnection', vi.fn());
  const capture = vi.fn();
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: capture } });
  const data = { ownPeerId: 'peer', roomId: 'hyderabad', space: 1, peers: [] };
  const emitWithAck = vi.fn(async () => ({ ok: true, data }));
  const socket = { connected: true, on: vi.fn(), off: vi.fn(), timeout: () => ({ emitWithAck }) } as unknown as ChatSocket;
  render(<RoomVoice roomId="hyderabad" socket={socket} guest={guest} openProfile={() => {}}/>);
  expect(await screen.findByText(/can reveal your public IP address/)).toBeTruthy();
  expect(emitWithAck).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Accept and enable voice' }));
  await waitFor(() => expect(emitWithAck).toHaveBeenCalledWith('webrtc:ready', { peerId: 'peer' }));
  expect(emitWithAck).toHaveBeenCalledWith('webrtc:join', { roomId: 'hyderabad', directConsent: true, matchId: undefined, screenCapable: true });
  expect(capture).not.toHaveBeenCalled();
});

it('releases a microphone granted after voice has closed without publishing it', async () => {
  const stop = vi.fn();
  const track = { stop } as unknown as MediaStreamTrack;
  let grant!: (stream: MediaStream) => void;
  const capture = vi.fn(() => new Promise<MediaStream>(resolve => { grant = resolve; }));
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: capture } });
  const emitWithAck = vi.fn();
  const socket = { connected: true, timeout: () => ({ emitWithAck }) } as unknown as ChatSocket;
  const mesh = new VoiceMesh(socket, 'peer', { mode: 'all', iceServers: [], timeoutMs: 15000, bitrate: 20000 },
    vi.fn(), vi.fn(), 1);
  const pending = mesh.toggleMic();
  mesh.close();
  grant({ getAudioTracks: () => [track], getTracks: () => [track] } as unknown as MediaStream);
  await pending;
  expect(capture).toHaveBeenCalledOnce();
  expect(stop).toHaveBeenCalledOnce();
  expect(emitWithAck).not.toHaveBeenCalled();
});
