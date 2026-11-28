// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { JunctionCard, Notice, ProfileDialog, Skeleton } from '../apps/web/src/ui';
import RoomVoice from '../apps/web/src/room-voice';
import { identity } from '../apps/web/src/api';
import type { ChatSocket } from '../apps/web/src/chat';
import { VoiceMesh } from '../apps/web/src/webrtc';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  identity.setState({ session: null });
});
HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };

it('renders real zero counts and a functional room entry button', () => {
  const join = vi.fn();
  render(<JunctionCard room={{ slug: 'hyderabad', name: 'Hyderabad Junction', city: 'Hyderabad', category: 'Hangout',
    description: 'Meet new people.', image: '/cities/hyderabad.svg', online: 0, voice: 0, lastActivityAt: null }} join={join}/>);
  expect(screen.getByText('Quiet now')).toBeTruthy();
  expect(screen.getAllByText('0')).toHaveLength(2);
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
  expect(emitWithAck).toHaveBeenCalledWith('webrtc:join', { roomId: 'hyderabad', directConsent: true, matchId: undefined });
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
