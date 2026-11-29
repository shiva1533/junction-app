import { outcome, type ChatSocket } from './chat';

const qualities = {
  standard: { width: 1280, height: 720, fps: 12, bitrate: 1_000_000 },
  low: { width: 854, height: 480, fps: 8, bitrate: 450_000 },
} as const;
export type ScreenQuality = keyof typeof qualities;
export type ScreenCaptureView = {
  pending: boolean; shareId?: string; video?: MediaStreamTrack; audio: boolean; bitrate: number; requestedAudio: boolean;
};
type Capture = { shareId?: string; stream?: MediaStream; active: boolean; quality: ScreenQuality; audio: boolean; requestedAudio: boolean };

export class ScreenCapture {
  private capture?: Capture;

  constructor(private socket: ChatSocket, private peerId: string, private changed: () => void, private error: (message: string) => void) {}

  get view(): ScreenCaptureView {
    const value = this.capture;
    return { pending: !!value && !value.active, shareId: value?.shareId, video: value?.active ? value.stream?.getVideoTracks()[0] : undefined,
      audio: !!value?.audio && value.active, requestedAudio: !!value?.requestedAudio, bitrate: qualities[value?.quality ?? 'standard'].bitrate };
  }

  get audio() {
    return this.capture?.active && this.capture.audio ? this.capture.stream?.getAudioTracks()[0] : undefined;
  }

  async start(quality: ScreenQuality, audio: boolean) {
    if (this.capture || !this.socket.connected) return;
    const devices = navigator.mediaDevices;
    if (!devices?.getDisplayMedia) throw Error('Screen capture is unavailable in this browser. You can still watch a shared screen.');
    const capture: Capture = { active: false, quality, audio: false, requestedAudio: audio };
    this.capture = capture;
    this.changed();
    const { width, height, fps } = qualities[quality];
    try {
      // The browser picker needs the original click. Reserve in parallel, and publish only after both succeed.
      const options = { video: { width: { ideal: width, max: width }, height: { ideal: height, max: height },
        frameRate: { ideal: fps, max: fps } }, audio, systemAudio: audio ? 'include' : 'exclude', selfBrowserSurface: 'exclude' } as const;
      const chosen = devices.getDisplayMedia(options).then(stream => {
        if (this.capture !== capture) { stream.getTracks().forEach(track => track.stop()); return; }
        capture.stream = stream;
        const video = stream.getVideoTracks()[0];
        if (!video || video.readyState === 'ended') throw Error('The display did not provide an active video track.');
        video.contentHint = 'detail';
        video.addEventListener('ended', () => { if (this.capture === capture) this.stop(); }, { once: true });
        const sound = stream.getAudioTracks()[0];
        for (const track of stream.getAudioTracks()) if (!audio || sound !== track) track.stop();
        if (audio && sound?.readyState === 'live') {
          capture.audio = true;
          sound.addEventListener('ended', () => {
            if (this.capture !== capture) return;
            capture.audio = false;
            if (capture.active && capture.shareId) void this.announce(capture.shareId, false).catch(() => {
              if (this.capture === capture) { this.stop(); this.error('Display audio status could not be updated. Try sharing again.'); }
            });
            this.changed();
          }, { once: true });
        }
      });
      const grant = this.socket.timeout(8000).emitWithAck('screen:request', { peerId: this.peerId }).then(ack => {
        const { shareId } = outcome<{ shareId: string }>(ack);
        if (this.capture === capture) capture.shareId = shareId;
        else this.release(shareId);
      });
      await Promise.all([grant, chosen]);
      if (this.capture !== capture || !capture.shareId || !capture.stream) return;
      const announcedAudio = capture.audio;
      await this.announce(capture.shareId, announcedAudio);
      if (this.capture !== capture) return;
      capture.active = true;
      if (announcedAudio && !capture.audio) await this.announce(capture.shareId, false);
      this.changed();
    } catch (failure) {
      if (this.capture !== capture) return;
      this.stop();
      const name = failure instanceof Error ? failure.name : '';
      // Browser cancellation and a denied picker both use NotAllowedError on some platforms.
      if (name === 'NotAllowedError' || name === 'AbortError') return;
      if (name === 'NotReadableError') throw Error('The browser could not capture that display. Try another tab, window, or screen.');
      if (name === 'InvalidStateError' || name === 'SecurityError') throw Error('Screen capture needs a focused, permitted browser tab.');
      throw failure;
    }
  }

  private async announce(shareId: string, audio: boolean) {
    outcome(await this.socket.timeout(8000).emitWithAck('screen:started', { peerId: this.peerId, shareId, audio }));
  }

  private release(shareId: string) {
    if (this.socket.connected) {
      void this.socket.timeout(8000).emitWithAck('screen:stopped', { peerId: this.peerId, shareId }).catch(() => {});
    }
  }

  stop() {
    const capture = this.capture;
    if (!capture) return;
    this.capture = undefined;
    capture.stream?.getTracks().forEach(track => track.stop());
    if (capture.shareId) this.release(capture.shareId);
    this.changed();
  }
}
