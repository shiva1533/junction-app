import { z } from 'zod';

export const avatars = ['comet', 'moon', 'spark', 'flower', 'wave', 'planet'] as const;
export const emojis = ['❤️', '😂', '👍', '🔥', '👏'] as const;
export const nickname = z.string().trim().min(3).max(24).regex(/^[\p{L}\p{N} _.-]+$/u, 'Use letters, numbers, spaces, dots, dashes or underscores');
export const profile = z.object({ nickname, avatar: z.enum(avatars) });
export const objectId = z.string().regex(/^[a-f0-9]{24}$/);
export const roomInput = z.object({ roomId: z.string().regex(/^[a-z][a-z0-9-]{1,39}$/) });
export const guestIdentifier = z.uuid();
export const socialProfile = z.object({
  bio: z.string().trim().max(160).refine(value => !/[\p{Cc}\p{Cf}]/u.test(value), 'Use plain text for your bio.'),
  language: z.string().trim().max(24).regex(/^[\p{L}\p{M} -]*$/u, 'Use a language name.'),
  favoriteRooms: z.array(roomInput.shape.roomId).max(5).refine(rooms => new Set(rooms).size === rooms.length),
  sharePresence: z.boolean(),
});
export const profileUpdate = profile.extend(socialProfile.partial().shape).strict();
export const sendInput = roomInput.extend({ clientMessageId: z.uuid(), content: z.string().trim().min(1).max(1000), replyTo: objectId.optional() });
export const reactionInput = roomInput.extend({ messageId: objectId, emoji: z.enum(emojis) });
export type Profile = z.infer<typeof profile>;
export type Guest = Profile & { guestId: string };
export type OwnProfile = Guest & Partial<z.infer<typeof socialProfile>>;
export type Session = { guest: OwnProfile; accessToken: string; expiresAt: number };
export type Friendship = { id: string; status: 'pending' | 'accepted' | 'rejected' | 'cancelled'; incoming: boolean };
export type SocialPerson = Guest & {
  bio: string; language: string; favoriteRooms: string[]; online?: boolean;
  friendship: Friendship | null; blocked: boolean;
};
export type FriendsPage = { people: SocialPerson[]; cursor: string | null };
export type Ack<T> = { ok: true; data: T } | { ok: false; error: { code: string; message: string } };
export type Junction = {
  slug: string; city: string; name: string; description: string; category: string; image: string;
  online: number; voice: number | null; lastActivityAt: string | null;
};
export type Message = {
  id: string; roomId: string; sender: Guest; clientMessageId: string; content: string;
  replyTo: { id: string; nickname: string; content: string } | null;
  reactions: Partial<Record<typeof emojis[number], string[]>>; createdAt: string; version: number;
};
export type History = { messages: Message[]; nextCursor: string | null };
export const voiceJoin = roomInput.extend({ directConsent: z.boolean(), matchId: guestIdentifier.optional() }).strict();
export const voiceMember = z.object({ peerId: guestIdentifier }).strict();
export const voiceSignal = z.object({
  peerId: guestIdentifier, target: guestIdentifier, signalId: guestIdentifier,
  signal: z.discriminatedUnion('type', [
    z.object({ type: z.literal('offer'), sdp: z.string().min(1).max(5000) }).strict(),
    z.object({ type: z.literal('answer'), sdp: z.string().min(1).max(5000) }).strict(),
    z.object({ type: z.literal('candidate'), candidate: z.string().min(1).max(2048),
      sdpMid: z.string().max(32).nullable(), sdpMLineIndex: z.number().int().min(0).max(15).nullable(),
      usernameFragment: z.string().max(256).nullable() }).strict(),
  ]),
}).strict();
export type IceSettings = {
  mode: 'all' | 'relay' | 'disabled';
  iceServers: { urls: string[]; username?: string; credential?: string }[];
  timeoutMs: number; bitrate: number;
};
export type VoicePeer = Guest & { peerId: string; microphone: boolean; hand: boolean };
export type VoiceSnapshot = { roomId: string; space: number; matchId?: string; ownPeerId: string; peers: VoicePeer[] };
export type MatchState = { status: 'idle' | 'waiting' } |
  { status: 'offered' | 'active'; id: string; guest: Guest; expiresAt: number };
type VoiceAck<T> = (response: Ack<T>) => void;
export type ClientEvents = {
  'webrtc:join': (input: z.infer<typeof voiceJoin>, ack: VoiceAck<VoiceSnapshot>) => void;
  'webrtc:ready': (input: z.infer<typeof voiceMember>, ack: VoiceAck<VoiceSnapshot>) => void;
  'webrtc:leave': (input: z.infer<typeof voiceMember>, ack: VoiceAck<null>) => void;
  'webrtc:signal': (input: z.infer<typeof voiceSignal>, ack: VoiceAck<null>) => void;
  'webrtc:mic': (input: z.infer<typeof voiceMember> & { on: boolean }, ack: VoiceAck<null>) => void;
  'webrtc:hand': (input: z.infer<typeof voiceMember> & { up: boolean }, ack: VoiceAck<null>) => void;
  'match:queue': (input: z.infer<typeof roomInput> & { directConsent: boolean }, ack: VoiceAck<null>) => void;
  'match:accept': (input: { id: string }, ack: VoiceAck<null>) => void;
  'match:cancel': (input: Record<string, never>, ack: VoiceAck<null>) => void;
  'room:join': (input: z.infer<typeof roomInput>, ack: (response: Ack<Guest[]>) => void) => void;
  'room:leave': (input: z.infer<typeof roomInput>, ack: (response: Ack<null>) => void) => void;
  'message:send': (input: z.infer<typeof sendInput>, ack: (response: Ack<Message>) => void) => void;
  'message:reply': (input: z.infer<typeof sendInput>, ack: (response: Ack<Message>) => void) => void;
  'message:reaction': (input: z.infer<typeof reactionInput>, ack: (response: Ack<Message>) => void) => void;
  'chat:typing': (input: z.infer<typeof roomInput> & { typing: boolean }, ack: (response: Ack<null>) => void) => void;
};
export type ServerEvents = {
  'social:updated': () => void;
  'webrtc:peers': (snapshot: VoiceSnapshot) => void;
  'webrtc:signal': (event: { to: string; from: string; signal: z.infer<typeof voiceSignal>['signal'] }) => void;
  'webrtc:revoked': (event: { peerId: string; message: string }) => void;
  'match:state': (state: MatchState) => void;
  'room:participants': (event: { roomId: string; participants: Guest[] }) => void;
  'room:user-joined': (event: { roomId: string; guest: Guest }) => void;
  'room:user-left': (event: { roomId: string; guest: Guest }) => void;
  'message:new': (message: Message) => void;
  'message:reaction': (message: Message) => void;
  'chat:typing': (event: { roomId: string; guest: Guest; typing: boolean }) => void;
};
