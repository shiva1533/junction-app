import { createHmac } from 'node:crypto';
import type { IceSettings } from '@junction/shared';
import { config, production } from './config.js';
import { AppError } from './errors.js';

export function iceUrls(raw: string, kind: 'stun' | 'turn') {
  const urls = raw.split(',').map(item => item.trim()).filter(Boolean);
  const pattern = kind === 'stun' ? /^stuns?:[a-z0-9.[\]:-]+$/i : /^turns?:[a-z0-9.[\]:-]+(?:\?transport=(?:udp|tcp))?$/i;
  const valid = (url: string) => {
    if (!pattern.test(url)) return false;
    try { return !!new URL('https://' + url.slice(url.indexOf(':') + 1)).hostname; }
    catch { return false; }
  };
  if (urls.length > 8 || !urls.every(valid)) throw new Error('Invalid WebRTC ICE server URLs');
  return urls;
}

const stun = iceUrls(config.WEBRTC_STUN_URLS, 'stun');
const turn = iceUrls(config.WEBRTC_TURN_URLS, 'turn');
export const iceMode = config.WEBRTC_ICE_MODE ?? (production ? 'disabled' : 'all');
const hasRelay = turn.length > 0 && (config.WEBRTC_TURN_SECRET?.length ?? 0) >= 32;

export function requireVoice(directConsent: boolean) {
  if (iceMode === 'disabled' || (iceMode === 'relay' && !hasRelay)) {
    throw new AppError(503, 'VOICE_UNAVAILABLE', 'Voice is unavailable on this deployment.');
  }
  if (iceMode === 'all' && !directConsent) {
    throw new AppError(403, 'VOICE_CONSENT_REQUIRED', 'Acknowledge the peer-to-peer privacy notice to join voice.');
  }
}

export function iceSettings(guestId: string): IceSettings {
  const iceServers: IceSettings['iceServers'] = [];
  if (iceMode === 'all' && stun.length) iceServers.push({ urls: stun });
  if (iceMode !== 'disabled' && hasRelay) {
    const username = Math.floor(Date.now() / 1000 + 3600) + ':' + guestId;
    const credential = createHmac('sha1', config.WEBRTC_TURN_SECRET!).update(username).digest('base64');
    iceServers.push({ urls: turn, username, credential });
  }
  return { mode: iceMode === 'relay' && !hasRelay ? 'disabled' : iceMode, iceServers,
    timeoutMs: config.WEBRTC_CONNECTION_TIMEOUT_MS, bitrate: config.WEBRTC_AUDIO_BITRATE_BPS };
}
