import { z } from 'zod';
import pino from 'pino';

const configuration = z.object({
  NODE_ENV: z.string().default('development'), PORT: z.coerce.number().int().positive().default(3000),
  MONGODB_URI: z.string().min(1), JWT_SECRET: z.string().min(32),
  WEB_ORIGINS: z.string().default('http://localhost:5173'),
  WEBRTC_ICE_MODE: z.enum(['all', 'relay', 'disabled']).optional(),
  WEBRTC_REACTION_COOLDOWN_MS: z.coerce.number().int().min(500).max(10_000).default(1000),
  WEBRTC_STUN_URLS: z.string().default(''),
  WEBRTC_TURN_URLS: z.string().default(''),
  WEBRTC_TURN_SECRET: z.string().optional(),
  WEBRTC_MAX_PEERS_PER_ROOM: z.coerce.number().int().min(2).max(4).default(4),
  WEBRTC_MAX_SPACES_PER_JUNCTION: z.coerce.number().int().min(1).max(16).default(4),
  WEBRTC_MAX_PARTICIPANTS: z.coerce.number().int().min(2).max(150).default(32),
  WEBRTC_CONNECTION_TIMEOUT_MS: z.coerce.number().int().min(3000).max(30000).default(15000),
  WEBRTC_AUDIO_BITRATE_BPS: z.coerce.number().int().min(16000).max(24000).default(20000),
  MODERATOR_GUEST_IDS: z.string().default(''),
  ROOM_EMPTY_RETENTION_MS: z.coerce.number().int().min(1000).max(86400000).default(300000),
  ROOM_CREATIONS_PER_DAY: z.coerce.number().int().min(1).max(25).default(5),
  CUSTOM_ROOM_IDLE_MS: z.coerce.number().int().min(300000).max(604800000).default(86400000),
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
});
const parsed = configuration.safeParse(process.env);
if (!parsed.success) throw new Error('Invalid configuration: ' + parsed.error.issues.map(issue => issue.path.join('.')).join(', '));
export const config = parsed.data;
export const origins = new Set(config.WEB_ORIGINS.split(',').map(value => new URL(value.trim()).origin));
export const production = config.NODE_ENV === 'production';
if (production && [...origins].some(origin => !origin.startsWith('https://'))) throw new Error('Production web origins must use HTTPS');
export const log = pino();
