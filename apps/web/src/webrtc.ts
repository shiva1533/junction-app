import type { IceSettings, ScreenShare, ServerEvents, VoicePeer, VoiceSnapshot } from '@junction/shared';
import { outcome, type ChatSocket } from './chat';
import { ScreenCapture, type ScreenCaptureView, type ScreenQuality } from './screen-capture';

type Signal = Parameters<ServerEvents['webrtc:signal']>[0]['signal'];
export type VoiceQuality = 1 | 2 | 3;
export type PeerView = VoicePeer & { connection: RTCPeerConnectionState; speaking: boolean; quality?: VoiceQuality };
type Peer = {
  pc: RTCPeerConnection; info: VoicePeer; initiator: boolean; sender?: RTCRtpSender; audio?: HTMLAudioElement;
  candidates: RTCIceCandidateInit[]; operations: Promise<void>; timer?: number; retry?: number;
  restarted: boolean; exhausted: boolean; wasConnected: boolean; remoteSpeaking: boolean;
  quality?: VoiceQuality;
  mic?: RTCRtpTransceiver; display?: RTCRtpTransceiver; displayAudio?: RTCRtpTransceiver;
  incomingVideo?: MediaStreamTrack; incomingDisplayAudio?: MediaStreamTrack;
  screenSample?: { timestamp: number; bytes: number; shareId: string };
};
export type VoiceMetrics = { sentBytes: number; receivedBytes: number; sentPackets: number; receivedPackets: number; rttMs: number | null; screenKbps: number | null };
export type ScreenView = { id: string; sharer: VoicePeer; video?: MediaStreamTrack; audio?: MediaStreamTrack; audioActive: boolean; local: boolean };
export type MeshState = {
  ownPeerId: string; space: number; people: PeerView[]; playback: boolean; microphone: boolean; hand: boolean; speaking: boolean;
  connection: 'Listening' | 'Connecting' | 'Connected' | 'Reconnecting' | 'Partially connected' | 'Connection failed';
  quality?: VoiceQuality;
  metrics: VoiceMetrics;
  capture: ScreenCaptureView; screen?: ScreenView;
};

export class VoiceMesh {
  private peers = new Map<string, Peer>();
  private track?: MediaStreamTrack;
  private micRun = 0;
  private disposed = false;
  private initialized = false;
  private playbackBlocked = new Set<string>();
  private speaker = true;
  private outputDeviceId = '';
  private volume = 1;
  private hand = false;
  private speaking = false;
  private statsBusy = false;
  private timer: number;
  private samples = 0;
  private metrics: VoiceMetrics = { sentBytes: 0, receivedBytes: 0, sentPackets: 0, receivedPackets: 0, rttMs: null, screenKbps: null };
  private voiceMembers: VoicePeer[] = [];
  private sharing?: ScreenShare;
  private screenCapture: ScreenCapture;

  constructor(
    private socket: ChatSocket, private ownId: string, private settings: IceSettings,
    private update: (state: MeshState) => void, private error: (message: string) => void,
    private space: number,
  ) {
    this.screenCapture = new ScreenCapture(socket, ownId, () => this.updateSharing(), error);
    this.timer = window.setInterval(() => { void this.sample(); }, 350);
  }

  startScreen(quality: ScreenQuality, audio: boolean) { return this.screenCapture.start(quality, audio); }
  stopScreen() { this.screenCapture.stop(); }

  reconcile(snapshot: VoiceSnapshot) {
    if (this.disposed || snapshot.ownPeerId !== this.ownId) return;
    this.initialized = true;
    if (this.sharing?.shareId !== snapshot.screen?.shareId) this.metrics = { ...this.metrics, screenKbps: null };
    this.sharing = snapshot.screen;
    this.voiceMembers = snapshot.peers;
    this.hand = snapshot.peers.find(person => person.peerId === this.ownId)?.hand ?? false;
    const remote = snapshot.peers.filter(person => person.peerId !== this.ownId);
    const ids = new Set(remote.map(person => person.peerId));
    for (const id of this.peers.keys()) if (!ids.has(id)) this.remove(id);
    for (const info of remote) {
      const peer = this.peers.get(info.peerId);
      if (peer) {
        peer.info = info;
        if (!info.microphone) peer.remoteSpeaking = false;
      } else this.add(info);
    }
    this.publish();
  }

  ensureInitialSnapshot(snapshot: VoiceSnapshot) {
    if (!this.initialized) this.reconcile(snapshot);
  }

  private publish() {
    if (this.disposed) return;
    const peers = [...this.peers.values()];
    const people = peers.map(({ pc, info, exhausted, remoteSpeaking, quality }) => ({ ...info,
      connection: exhausted ? 'failed' as const
        : pc.connectionState === 'failed' ? 'connecting' as const : pc.connectionState,
      quality: pc.connectionState === 'connected' ? quality : undefined,
      speaking: remoteSpeaking && pc.connectionState === 'connected' && info.microphone }));
    const connected = peers.filter(peer => peer.pc.connectionState === 'connected').length;
    const connection = !peers.length ? 'Listening'
      : connected === peers.length ? 'Connected'
      : connected > 0 ? 'Partially connected'
      : peers.every(peer => peer.exhausted) ? 'Connection failed'
      : peers.some(peer => peer.wasConnected || peer.restarted) ? 'Reconnecting' : 'Connecting';
    const quality = people.reduce<VoiceQuality | undefined>((worst, peer) =>
      peer.quality === undefined || worst !== undefined && worst <= peer.quality ? worst : peer.quality, undefined);
    const capture = this.screenCapture.view;
    const active = this.sharing?.peerId === this.ownId && this.sharing.shareId !== capture.shareId ? undefined : this.sharing;
    const sharer = active && this.voiceMembers.find(person => person.peerId === active.peerId);
    const remote = sharer && this.peers.get(sharer.peerId);
    const screen = sharer && active ? {
      id: active.shareId, sharer, local: sharer.peerId === this.ownId, video: sharer.peerId === this.ownId ? capture.video : remote?.incomingVideo,
      audio: active.audio ? remote?.incomingDisplayAudio : undefined, audioActive: active.audio,
    } : undefined;
    this.update({ ownPeerId: this.ownId, space: this.space, people, connection, playback: this.playbackBlocked.size === 0, capture, screen,
      microphone: this.track?.readyState === 'live' && this.track.enabled, hand: this.hand,
      speaking: this.speaking && !!this.track?.enabled, quality, metrics: this.metrics });
  }

  private async send(target: string, signal: Signal) {
    if (this.disposed || !this.socket.connected || !this.peers.has(target)) return;
    outcome(await this.socket.timeout(8000).emitWithAck('webrtc:signal', {
      peerId: this.ownId, target, signalId: crypto.randomUUID(), signal,
    }));
  }

  private updateSharing() {
    if (this.disposed) return;
    for (const peer of this.peers.values()) this.serial(peer, () => this.attachDisplay(peer));
    this.publish();
  }

  private serial(peer: Peer, operation: () => Promise<void>) {
    peer.operations = peer.operations.then(async () => {
      if (!this.disposed && this.peers.get(peer.info.peerId) === peer && peer.pc.signalingState !== 'closed') await operation();
    }).catch(() => {
      if (!this.disposed && this.peers.get(peer.info.peerId) === peer) this.error('A peer could not negotiate voice or screen media. Retry if it does not recover.');
    });
  }

  private add(info: VoicePeer) {
    const pc = new RTCPeerConnection({ iceServers: this.settings.iceServers,
      iceTransportPolicy: this.settings.mode === 'relay' ? 'relay' : 'all' });
    const peer: Peer = { pc, info, initiator: this.ownId < info.peerId, candidates: [],
      operations: Promise.resolve(), restarted: false, exhausted: false, wasConnected: false, remoteSpeaking: false };
    this.peers.set(info.peerId, peer);
    pc.onicecandidate = ({ candidate }) => {
      if (!candidate?.candidate) return;
      void this.send(info.peerId, { type: 'candidate', candidate: candidate.candidate,
        sdpMid: candidate.sdpMid, sdpMLineIndex: candidate.sdpMLineIndex,
        usernameFragment: candidate.usernameFragment ?? null }).catch(() => {});
    };
    pc.ontrack = ({ track, transceiver }) => {
      const index = pc.getTransceivers().indexOf(transceiver);
      if (index === 1 || index === 2) {
        if (!info.screenCapable || (index === 1 ? track.kind !== 'video' : track.kind !== 'audio')) return;
        if (index === 1) peer.incomingVideo = track;
        else peer.incomingDisplayAudio = track;
        this.publish();
        return;
      }
      if (index !== 0 || track.kind !== 'audio') return;
      const audio = peer.audio ?? new Audio();
      peer.audio = audio;
      audio.srcObject = new MediaStream([track]);
      audio.muted = !this.speaker;
      audio.volume = this.volume;
      track.onended = () => {
        track.onended = null;
        if (peer.audio === audio && (audio.srcObject as MediaStream | null)?.getAudioTracks()[0] === track) {
          this.detach(peer);
          this.publish();
        }
      };
      const deviceId = this.outputDeviceId;
      if (deviceId && typeof audio.setSinkId === 'function') {
        void audio.setSinkId(deviceId).catch(() => {}).then(() => {
          if (peer.audio === audio) return this.play(peer);
        });
      } else void this.play(peer);
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState !== 'connected') peer.quality = undefined;
      if (pc.connectionState === 'connected') {
        clearTimeout(peer.timer);
        clearTimeout(peer.retry);
        peer.timer = undefined;
        peer.retry = undefined;
        peer.wasConnected = true;
        peer.restarted = false;
        peer.exhausted = false;
      }
      if (pc.connectionState === 'disconnected' || pc.connectionState === 'failed') {
        if (!peer.exhausted) {
          this.watch(peer);
          if (!peer.restarted) this.scheduleRestart(peer, 1500);
        }
      }
      this.publish();
    };
    this.watch(peer);
    if (peer.initiator) {
      this.serial(peer, async () => {
        const transceiver = pc.addTransceiver('audio', { direction: 'sendrecv', sendEncodings: [{ maxBitrate: this.settings.bitrate }] });
        if (info.screenCapable && this.voiceMembers.find(person => person.peerId === this.ownId)?.screenCapable) {
          peer.display = pc.addTransceiver('video', { direction: 'sendrecv' });
          peer.displayAudio = pc.addTransceiver('audio', { direction: 'sendrecv' });
        }
        await this.setupSender(peer, transceiver);
        await this.attachDisplay(peer);
        await this.offer(peer);
      });
    }
  }

  private watch(peer: Peer) {
    peer.timer ??= window.setTimeout(() => {
      peer.timer = undefined;
      if (peer.pc.connectionState === 'connected') {
        peer.restarted = false;
      } else if (!peer.restarted) {
        this.scheduleRestart(peer);
      } else {
        this.exhaust(peer);
      }
    }, this.settings.timeoutMs);
  }

  private exhaust(peer: Peer) {
    peer.exhausted = true;
    const peers = [...this.peers.values()];
    if (peers.some(other => other.wasConnected) && peers.every(other => other.exhausted)) {
      this.stopMic();
      this.stopScreen();
    }
    this.publish();
  }

  private scheduleRestart(peer: Peer, delay = 0, requested = false) {
    if (peer.retry !== undefined || peer.restarted && !peer.exhausted) return;
    peer.retry = window.setTimeout(() => {
      peer.retry = undefined;
      this.serial(peer, async () => {
        if (!requested && peer.pc.connectionState === 'connected') return;
        if (peer.pc.signalingState !== 'stable') {
          if (peer.timer === undefined) this.exhaust(peer);
          return;
        }
        peer.restarted = true;
        peer.exhausted = false;
        clearTimeout(peer.timer);
        peer.timer = undefined;
        this.watch(peer);
        this.publish();
        if (peer.initiator) await this.offer(peer, true);
        else await this.send(peer.info.peerId, { type: 'restart' });
      });
    }, delay);
  }

  retryFailedPeers() {
    const failed = [...this.peers.values()].filter(peer => peer.exhausted);
    if (!failed.length || failed.some(peer => peer.pc.signalingState !== 'stable')) return false;
    for (const peer of failed) this.scheduleRestart(peer);
    return true;
  }

  private async offer(peer: Peer, restart = false) {
    const { pc } = peer;
    if (pc.signalingState !== 'stable') return;
    await pc.setLocalDescription(await pc.createOffer({ iceRestart: restart }));
    if (pc.localDescription) await this.send(peer.info.peerId, { type: 'offer', sdp: pc.localDescription.sdp });
  }

  receive(event: Parameters<ServerEvents['webrtc:signal']>[0]) {
    const peer = this.peers.get(event.from);
    if (event.to !== this.ownId || !peer) return;
    const { pc } = peer;
    const { signal } = event;
    if (signal.type === 'restart') {
      if (peer.initiator) this.scheduleRestart(peer, 0, true);
      return;
    }
    this.serial(peer, async () => {
      if (signal.type === 'candidate') {
        const { type: _, ...candidate } = signal;
        if (this.currentCandidate(pc, candidate)) await pc.addIceCandidate(candidate).catch(() => {});
        else if (peer.candidates.length < 64) peer.candidates.push(candidate);
        return;
      }
      if ((signal.type === 'offer') === peer.initiator) return;
      await pc.setRemoteDescription(signal);
      for (const candidate of peer.candidates.splice(0)) {
        if (this.currentCandidate(pc, candidate)) await pc.addIceCandidate(candidate).catch(() => {});
      }
      if (signal.type === 'offer') {
        const [audio, display, displayAudio] = pc.getTransceivers();
        if (!audio || audio.receiver.track.kind !== 'audio') return;
        audio.direction = 'sendrecv';
        if (display && displayAudio && peer.info.screenCapable) {
          peer.display = display;
          peer.displayAudio = displayAudio;
          display.direction = 'sendrecv';
          displayAudio.direction = 'sendrecv';
        }
        await this.setupSender(peer, audio);
        await this.attachDisplay(peer);
        await pc.setLocalDescription(await pc.createAnswer());
        if (pc.localDescription) await this.send(peer.info.peerId, { type: 'answer', sdp: pc.localDescription.sdp });
      }
    });
  }

  private currentCandidate(pc: RTCPeerConnection, candidate: RTCIceCandidateInit) {
    return !!pc.remoteDescription && (!candidate.usernameFragment || pc.remoteDescription.sdp
      .split(/\r?\n/).includes('a=ice-ufrag:' + candidate.usernameFragment));
  }

  private async setupSender(peer: Peer, audio: RTCRtpTransceiver) {
    peer.mic = audio;
    peer.sender = audio.sender;
    const codecs = RTCRtpReceiver.getCapabilities?.('audio')?.codecs;
    const opus = codecs?.filter(codec => codec.mimeType.toLowerCase() === 'audio/opus');
    if (opus?.length) {
      try { audio.setCodecPreferences(opus); } catch { /* Use the browser defaults. */ }
    }
    if (this.track) await this.attachMic(audio.sender, this.track);
  }

  private async attachDisplay(peer: Peer) {
    if (!peer.display || !peer.displayAudio) return;
    const video = peer.display.sender;
    const audio = peer.displayAudio.sender;
    const capturedVideo = this.screenCapture.view.video ?? null;
    const capturedAudio = this.screenCapture.audio ?? null;
    if (video.track !== capturedVideo) await video.replaceTrack(capturedVideo);
    if (audio.track !== capturedAudio) await audio.replaceTrack(capturedAudio);
    const parameters = video.getParameters();
    if (capturedVideo && parameters.encodings.length) {
      parameters.encodings[0].maxBitrate = this.screenCapture.view.bitrate;
      parameters.degradationPreference = 'maintain-resolution';
      await video.setParameters(parameters).catch(() => {});
    }
  }

  private async attachMic(sender: RTCRtpSender, track: MediaStreamTrack) {
    await sender.replaceTrack(track);
    await this.setSenderBitrate(sender);
  }

  private async setSenderBitrate(sender: RTCRtpSender) {
    const parameters = sender.getParameters();
    if (parameters.encodings.length) {
      parameters.encodings[0].maxBitrate = this.settings.bitrate;
      await sender.setParameters(parameters).catch(() => {});
    }
  }

  setBitrate(bitrate: number) {
    this.settings = { ...this.settings, bitrate };
    for (const peer of this.peers.values()) {
      if (peer.sender && peer.pc.connectionState !== 'closed') void this.setSenderBitrate(peer.sender).catch(() => {});
    }
  }

  async toggleMic() {
    if (this.track) { this.stopMic(); return; }
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('Microphone access requires HTTPS and a supported browser.');
    const run = ++this.micRun;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: { ideal: 1 }, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    }).catch((failure: DOMException) => {
      throw new Error(failure.name === 'NotAllowedError' ? 'Microphone permission was denied.' : 'The microphone could not be opened.');
    });
    const track = stream.getAudioTracks()[0];
    if (!track || this.disposed || run !== this.micRun || !this.socket.connected) {
      stream.getTracks().forEach(item => item.stop());
      return;
    }
    await this.resumeMic(track);
  }

  // Move an explicitly enabled microphone to a replacement mesh after a short transport outage.
  takeMicrophone() {
    const track = this.track;
    if (!track?.enabled || track.readyState !== 'live') return;
    track.enabled = false;
    track.onended = null;
    this.track = undefined;
    this.micRun++;
    return track;
  }

  async resumeMic(track: MediaStreamTrack) {
    if (this.disposed || !this.socket.connected || this.track || track.readyState !== 'live') {
      track.stop();
      return;
    }
    const run = ++this.micRun;
    this.track = track;
    track.enabled = false;
    track.onended = () => { this.stopMic(); this.error('The microphone was disconnected.'); };
    try {
      await Promise.all([...this.peers.values()].filter(peer => peer.pc.signalingState !== 'closed')
        .map(peer => peer.sender && this.attachMic(peer.sender, track)));
      if (this.disposed || run !== this.micRun) return;
      outcome(await this.socket.timeout(8000).emitWithAck('webrtc:mic', { peerId: this.ownId, on: true }));
      if (this.disposed || run !== this.micRun) return;
      track.enabled = true;
      this.publish();
    } catch {
      if (this.disposed || run !== this.micRun) return;
      this.stopMic();
      throw new Error('The microphone could not be published.');
    }
  }

  private stopMic() {
    this.micRun++;
    const track = this.track;
    this.track = undefined;
    this.speaking = false;
    if (!track) return;
    track.onended = null;
    track.stop();
    for (const peer of this.peers.values()) void peer.sender?.replaceTrack(null).catch(() => {});
    if (!this.disposed && this.socket.connected) {
      void this.socket.timeout(8000).emitWithAck('webrtc:mic', { peerId: this.ownId, on: false }).catch(() => {});
    }
    this.publish();
  }

  async setHand() {
    outcome(await this.socket.timeout(8000).emitWithAck('webrtc:hand', { peerId: this.ownId, up: !this.hand }));
  }

  setPlayback(speaker: boolean, volume: number) {
    this.speaker = speaker;
    this.volume = volume;
    for (const peer of this.peers.values()) if (peer.audio) {
      peer.audio.muted = !speaker;
      peer.audio.volume = volume;
    }
  }

  async setOutputDevice(deviceId: string) {
    const players = [...this.peers.values()].flatMap(peer => peer.audio ? [peer.audio] : []);
    const previous = this.outputDeviceId;
    this.outputDeviceId = deviceId;
    const results = await Promise.allSettled(players.map(player => player.setSinkId(deviceId)));
    if (results.some(result => result.status === 'rejected')) {
      this.outputDeviceId = previous;
      const current = [...this.peers.values()].flatMap(peer => peer.audio ? [peer.audio] : []);
      await Promise.allSettled(current.map(player => player.setSinkId(previous)));
      throw new Error('Could not switch the voice output.');
    }
  }

  private async play(peer: Peer) {
    const audio = peer.audio;
    if (!audio) return;
    const previous = this.playbackBlocked.size;
    try {
      await audio.play();
      if (peer.audio === audio) this.playbackBlocked.delete(peer.info.peerId);
    } catch {
      if (peer.audio === audio) this.playbackBlocked.add(peer.info.peerId);
    }
    if (previous !== this.playbackBlocked.size) this.publish();
  }

  enableAudio() { return Promise.all([...this.peers.values()].map(peer => this.play(peer))); }

  private async sample() {
    if (this.statsBusy || this.disposed || !this.peers.size) return;
    this.statsBusy = true;
    const metrics = { sentBytes: 0, receivedBytes: 0, sentPackets: 0, receivedPackets: 0, rttMs: 0 };
    const readMetrics = ++this.samples % 14 === 0;
    let changed = false;
    let localSpeaking = false;
    let screenRate = 0;
    let screenSamples = 0;
    try {
      await Promise.all([...this.peers.values()].map(async peer => {
        if (peer.pc.connectionState !== 'connected') return;
        const stats = await peer.pc.getStats().catch(() => null);
        if (!stats) return;
        let speaking = false;
        let screenBytes = 0;
        let rtt: number | undefined;
        let jitter: number | undefined;
        stats.forEach(row => {
          if (row.type === 'inbound-rtp' && row.kind === 'audio') {
            speaking ||= peer.info.microphone && (row.mid === peer.mic?.mid || row.trackIdentifier === peer.mic?.receiver.track.id) &&
              (row.audioLevel ?? 0) > 0.035;
            if (readMetrics && (typeof row.mid === 'string' && row.mid === peer.mic?.mid ||
                typeof row.trackIdentifier === 'string' && row.trackIdentifier === peer.mic?.receiver.track.id) &&
                Number.isFinite(row.jitter)) jitter = row.jitter;
            metrics.receivedPackets += row.packetsReceived ?? 0;
          }
          if (row.type === 'outbound-rtp' && row.kind === 'audio') metrics.sentPackets += row.packetsSent ?? 0;
          if (row.type === 'media-source' && row.kind === 'audio' && row.trackIdentifier === this.track?.id) localSpeaking ||= (row.audioLevel ?? 0) > 0.035;
          if (readMetrics && (row.mid === peer.display?.mid || row.mid === peer.displayAudio?.mid) && typeof row.mid === 'string') {
            if (this.sharing?.peerId === this.ownId && row.type === 'outbound-rtp') screenBytes += row.bytesSent ?? 0;
            if (this.sharing?.peerId === peer.info.peerId && row.type === 'inbound-rtp') screenBytes += row.bytesReceived ?? 0;
          }
          if (row.type === 'transport') {
            const pair = stats.get(row.selectedCandidatePairId);
            metrics.sentBytes += pair?.bytesSent ?? 0;
            metrics.receivedBytes += pair?.bytesReceived ?? 0;
            if (Number.isFinite(pair?.currentRoundTripTime)) {
              rtt = pair.currentRoundTripTime;
              metrics.rttMs = Math.max(metrics.rttMs, pair.currentRoundTripTime * 1000);
            }
          }
        });
        if (readMetrics && peer.pc.connectionState === 'connected' && this.peers.get(peer.info.peerId) === peer) {
          peer.quality = rtt === undefined ? undefined
            : rtt >= 0.35 || (jitter ?? 0) >= 0.06 ? 1
            : rtt >= 0.15 || (jitter ?? 0) >= 0.03 ? 2 : 3;
        }
        changed ||= peer.remoteSpeaking !== speaking;
        peer.remoteSpeaking = speaking;
        if (readMetrics && this.sharing && (this.sharing.peerId === this.ownId || this.sharing.peerId === peer.info.peerId)) {
          const timestamp = performance.now();
          const previous = peer.screenSample;
          if (previous?.shareId === this.sharing.shareId && screenBytes >= previous.bytes && timestamp > previous.timestamp) {
            screenRate += (screenBytes - previous.bytes) * 8 / (timestamp - previous.timestamp);
            screenSamples++;
          }
          peer.screenSample = { timestamp, bytes: screenBytes, shareId: this.sharing.shareId };
        }
      }));
      changed ||= this.speaking !== localSpeaking;
      this.speaking = localSpeaking;
      if (readMetrics) this.metrics = { ...metrics, rttMs: metrics.rttMs || null, screenKbps: screenSamples ? Math.round(screenRate) : null };
      if (changed || readMetrics) this.publish();
    } finally { this.statsBusy = false; }
  }

  private detach(peer: Peer) {
    const audio = peer.audio;
    peer.audio = undefined;
    this.playbackBlocked.delete(peer.info.peerId);
    if (audio) {
      const stream = audio.srcObject as MediaStream | null;
      stream?.getTracks().forEach(track => { track.onended = null; });
      audio.pause();
      audio.srcObject = null;
    }
  }

  private remove(id: string) {
    const peer = this.peers.get(id);
    if (!peer) return;
    this.peers.delete(id);
    clearTimeout(peer.timer);
    clearTimeout(peer.retry);
    peer.timer = undefined;
    peer.retry = undefined;
    peer.pc.onicecandidate = peer.pc.onconnectionstatechange = peer.pc.ontrack = null;
    this.detach(peer);
    peer.incomingVideo = peer.incomingDisplayAudio = undefined;
    peer.pc.close();
  }

  close() {
    this.disposed = true;
    clearInterval(this.timer);
    this.stopMic();
    this.stopScreen();
    for (const id of this.peers.keys()) this.remove(id);
  }
}
