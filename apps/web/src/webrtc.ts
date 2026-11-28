import type { IceSettings, ServerEvents, VoicePeer, VoiceSnapshot } from '@junction/shared';
import { outcome, type ChatSocket } from './chat';

type Signal = Parameters<ServerEvents['webrtc:signal']>[0]['signal'];
export type PeerView = VoicePeer & { connection: RTCPeerConnectionState; speaking: boolean };
type Peer = {
  pc: RTCPeerConnection; info: VoicePeer; initiator: boolean; sender?: RTCRtpSender; audio?: HTMLAudioElement;
  candidates: RTCIceCandidateInit[]; operations: Promise<void>; timer?: number; retry?: number;
  restarted: boolean; wasConnected: boolean; remoteSpeaking: boolean;
};
export type VoiceMetrics = { sentBytes: number; receivedBytes: number; sentPackets: number; receivedPackets: number; rttMs: number | null };
export type MeshState = {
  space: number; people: PeerView[]; playback: boolean; microphone: boolean; hand: boolean; speaking: boolean;
  connection: 'Listening' | 'Connecting' | 'Connected' | 'Reconnecting' | 'Connection failed';
  metrics: VoiceMetrics;
};

export class VoiceMesh {
  private peers = new Map<string, Peer>();
  private track?: MediaStreamTrack;
  private micRun = 0;
  private disposed = false;
  private initialized = false;
  private playbackBlocked = new Set<string>();
  private speaker = true;
  private volume = 1;
  private hand = false;
  private speaking = false;
  private statsBusy = false;
  private timer: number;
  private samples = 0;
  private metrics: VoiceMetrics = { sentBytes: 0, receivedBytes: 0, sentPackets: 0, receivedPackets: 0, rttMs: null };

  constructor(
    private socket: ChatSocket, private ownId: string, private settings: IceSettings,
    private update: (state: MeshState) => void, private error: (message: string) => void,
    private space: number,
  ) {
    this.timer = window.setInterval(() => { void this.sample(); }, 350);
  }

  reconcile(snapshot: VoiceSnapshot) {
    if (this.disposed || snapshot.ownPeerId !== this.ownId) return;
    this.initialized = true;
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
    const people = peers.map(peer => ({ ...peer.info, connection: peer.pc.connectionState,
      speaking: peer.remoteSpeaking && peer.pc.connectionState === 'connected' && peer.info.microphone }));
    const connection = !peers.length ? 'Listening'
      : peers.every(peer => peer.pc.connectionState === 'connected') ? 'Connected'
      : peers.some(peer => peer.pc.connectionState === 'closed' || peer.pc.connectionState === 'failed' && !peer.timer) ? 'Connection failed'
      : peers.some(peer => peer.wasConnected || peer.restarted) ? 'Reconnecting' : 'Connecting';
    this.update({ space: this.space, people, connection, playback: this.playbackBlocked.size === 0,
      microphone: this.track?.readyState === 'live' && this.track.enabled, hand: this.hand,
      speaking: this.speaking && !!this.track?.enabled, metrics: this.metrics });
  }

  private async send(target: string, signal: Signal) {
    if (this.disposed || !this.socket.connected || !this.peers.has(target)) return;
    outcome(await this.socket.timeout(8000).emitWithAck('webrtc:signal', {
      peerId: this.ownId, target, signalId: crypto.randomUUID(), signal,
    }));
  }

  private serial(peer: Peer, operation: () => Promise<void>) {
    peer.operations = peer.operations.then(async () => {
      if (!this.disposed && this.peers.get(peer.info.peerId) === peer && peer.pc.signalingState !== 'closed') await operation();
    }).catch(() => {
      if (!this.disposed && this.peers.get(peer.info.peerId) === peer) this.error('A voice peer could not negotiate audio. Retry if it does not recover.');
    });
  }

  private add(info: VoicePeer) {
    const pc = new RTCPeerConnection({ iceServers: this.settings.iceServers,
      iceTransportPolicy: this.settings.mode === 'relay' ? 'relay' : 'all' });
    const peer: Peer = { pc, info, initiator: this.ownId < info.peerId, candidates: [],
      operations: Promise.resolve(), restarted: false, wasConnected: false, remoteSpeaking: false };
    this.peers.set(info.peerId, peer);
    pc.onicecandidate = ({ candidate }) => {
      if (!candidate) return;
      void this.send(info.peerId, { type: 'candidate', candidate: candidate.candidate,
        sdpMid: candidate.sdpMid, sdpMLineIndex: candidate.sdpMLineIndex,
        usernameFragment: candidate.usernameFragment ?? null }).catch(() => {});
    };
    pc.ontrack = ({ track }) => {
      if (track.kind !== 'audio') return;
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
      void this.play(peer);
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') {
        clearTimeout(peer.timer);
        clearTimeout(peer.retry);
        peer.timer = undefined;
        peer.retry = undefined;
        peer.wasConnected = true;
        peer.restarted = false;
      }
      if (pc.connectionState === 'disconnected' || pc.connectionState === 'failed') {
        if (peer.wasConnected) this.stopMic();
        if (peer.initiator && !peer.restarted && peer.retry === undefined) {
          peer.retry = window.setTimeout(() => {
            peer.retry = undefined;
            peer.restarted = true;
            this.serial(peer, () => this.offer(peer, true));
          }, 1500);
        }
        this.watch(peer);
      }
      this.publish();
    };
    this.watch(peer);
    if (peer.initiator) {
      this.serial(peer, async () => {
        const transceiver = pc.addTransceiver('audio', { direction: 'sendrecv', sendEncodings: [{ maxBitrate: this.settings.bitrate }] });
        await this.setupSender(peer, transceiver);
        await this.offer(peer);
      });
    }
  }

  private watch(peer: Peer) {
    peer.timer ??= window.setTimeout(() => {
      peer.timer = undefined;
      if (peer.pc.connectionState !== 'connected') {
        this.remove(peer.info.peerId, false);
        this.error('A peer could not connect. Use Retry Voice to reconnect.');
        this.publish();
      }
    }, this.settings.timeoutMs);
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
        const audio = pc.getTransceivers()[0];
        if (!audio || audio.receiver.track.kind !== 'audio') return;
        audio.direction = 'sendrecv';
        await this.setupSender(peer, audio);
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
    peer.sender = audio.sender;
    const codecs = RTCRtpReceiver.getCapabilities?.('audio')?.codecs;
    const opus = codecs?.filter(codec => codec.mimeType.toLowerCase() === 'audio/opus');
    if (opus?.length) {
      try { audio.setCodecPreferences(opus); } catch { /* Use the browser defaults. */ }
    }
    if (this.track) await this.attachMic(audio.sender, this.track);
  }

  private async attachMic(sender: RTCRtpSender, track: MediaStreamTrack) {
    await sender.replaceTrack(track);
    const parameters = sender.getParameters();
    if (parameters.encodings.length) {
      parameters.encodings[0].maxBitrate = this.settings.bitrate;
      await sender.setParameters(parameters).catch(() => {});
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
    try {
      await Promise.all([...this.peers.values()].map(async peer => {
        if (peer.pc.connectionState !== 'connected') return;
        const stats = await peer.pc.getStats().catch(() => null);
        if (!stats) return;
        let speaking = false;
        stats.forEach(row => {
          if (row.type === 'inbound-rtp' && row.kind === 'audio') {
            speaking ||= peer.info.microphone && (row.audioLevel ?? 0) > 0.035;
            metrics.receivedPackets += row.packetsReceived ?? 0;
          }
          if (row.type === 'outbound-rtp' && row.kind === 'audio') metrics.sentPackets += row.packetsSent ?? 0;
          if (row.type === 'media-source' && row.kind === 'audio') localSpeaking ||= (row.audioLevel ?? 0) > 0.035;
          if (row.type === 'transport') {
            const pair = stats.get(row.selectedCandidatePairId);
            metrics.sentBytes += pair?.bytesSent ?? 0;
            metrics.receivedBytes += pair?.bytesReceived ?? 0;
            metrics.rttMs = Math.max(metrics.rttMs, (pair?.currentRoundTripTime ?? 0) * 1000);
          }
        });
        changed ||= peer.remoteSpeaking !== speaking;
        peer.remoteSpeaking = speaking;
      }));
      changed ||= this.speaking !== localSpeaking;
      this.speaking = localSpeaking;
      if (readMetrics) this.metrics = { ...metrics, rttMs: metrics.rttMs || null };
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

  private remove(id: string, forget = true) {
    const peer = this.peers.get(id);
    if (!peer) return;
    if (forget) this.peers.delete(id);
    clearTimeout(peer.timer);
    clearTimeout(peer.retry);
    peer.timer = undefined;
    peer.retry = undefined;
    peer.pc.onicecandidate = peer.pc.onconnectionstatechange = peer.pc.ontrack = null;
    this.detach(peer);
    peer.pc.close();
  }

  close() {
    this.disposed = true;
    clearInterval(this.timer);
    this.stopMic();
    for (const id of this.peers.keys()) this.remove(id);
  }
}
