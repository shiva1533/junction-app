import { z } from 'zod';

export const avatars = ['comet', 'moon', 'spark', 'flower', 'wave', 'planet', 'alex', 'asha', 'eli', 'imani', 'kai', 'noor'] as const;
export const emojis = ['❤️', '😂', '👍', '🔥', '👏'] as const;
export const nickname = z.string().trim().min(3).max(24).regex(/^[\p{L}\p{N} _.-]+$/u, 'Use letters, numbers, spaces, dots, dashes or underscores');
export const profile = z.object({ nickname, avatar: z.enum(avatars) });
export const objectId = z.string().regex(/^[a-f0-9]{24}$/);
export const roomInput = z.object({ roomId: z.string().regex(/^[a-z][a-z0-9-]{1,39}$/) });
export const guestIdentifier = z.uuid();
export const roomCategories = ['General Talk', 'Friendship', 'Gaming', 'Study', 'Technology', 'Music', 'Ask a Local'] as const;
export const roomThemes = ['Moss', 'Ocean', 'Berry', 'Amber', 'Slate'] as const;
export const accentPalettes = ['Moss', 'Ocean', 'Rose', 'Sand', 'Violet', 'Sunset', 'Slate', 'Mint'] as const;
export const chatBackgrounds = ['Dots', 'Plain', 'Glow', 'Waves'] as const;
export const profileCovers = ['Hills', 'Water', 'Dusk'] as const;
export const appearanceSettings = z.object({
  mode: z.enum(['Dark', 'Light']), accent: z.enum(accentPalettes), chatBackground: z.enum(chatBackgrounds), seasonal: z.boolean(),
}).strict();
export const notificationSettings = z.object({
  friendRequests: z.boolean(), privateMessages: z.boolean(), groupMessages: z.boolean(),
  junctionActivity: z.boolean(), sound: z.boolean(), desktop: z.boolean(), doNotDisturb: z.boolean(),
  messagePreviews: z.boolean().optional(),
}).strict();
export const defaultAppearance: AppearanceSettings = { mode: 'Dark', accent: 'Slate', chatBackground: 'Plain', seasonal: false };
export const defaultNotifications: NotificationSettings = {
  friendRequests: true, privateMessages: true, groupMessages: true, junctionActivity: false, sound: false, desktop: false, doNotDisturb: false,
  messagePreviews: true,
};
export type AppearanceSettings = z.infer<typeof appearanceSettings>;
export type NotificationSettings = z.infer<typeof notificationSettings>;
export type NotificationKind = 'friendRequests' | 'privateMessages' | 'groupMessages' | 'junctionActivity';
export const photoKind = z.enum(['avatar', 'cover']);
export type PhotoKind = z.infer<typeof photoKind>;
export const photoDimensions = { avatar: [256, 256], cover: [640, 240] } as const;
export const roomCapacity = z.union([z.literal(4), z.literal(6), z.literal(8), z.literal(10), z.literal(20)]);
export const roomTitle = z.string().trim().min(1).max(25).refine(value => value.split(/\s+/).length <= 3, 'Use at most three words.')
  .refine(value => !/[\p{Cc}\p{Cf}]/u.test(value), 'Use plain text.');
export const customRoomInput = z.object({
  name: roomTitle, city: roomInput.shape.roomId, description: z.string().trim().max(200),
  visibility: z.enum(['public', 'private']), capacity: roomCapacity, category: z.enum(roomCategories),
  language: z.string().trim().min(2).max(28).regex(/^[\p{L}\p{M} -]+$/u), theme: z.enum(roomThemes),
  password: z.string().min(8).max(128).optional(), coverImage: z.string().max(131120).optional(),
}).strict();
export const roomAdmission = z.object({ password: z.string().max(128).optional(), invite: z.string().regex(/^[A-Za-z0-9_-]{43}$/).optional() }).strict();
export const usernameInput = z.string().trim().toLowerCase().regex(/^[a-z0-9_]{3,24}$/, 'Use 3–24 letters, numbers or underscores.');
export const availableUsername = usernameInput.refine(value =>
  !/^(?:admin|administrator|junction|moderator|mod|support|staff|system|root|official|security|help|api|guest)(?:$|_)/.test(value),
  'Choose a username that does not use a reserved name.');
export const usernameCooldown = 14 * 86_400_000;
export const passwordInput = z.string().min(12, 'Use at least 12 characters.').max(128);
export const registration = z.object({ username: availableUsername, password: passwordInput, confirm: passwordInput }).strict()
  .refine(value => value.password === value.confirm, { path: ['confirm'], message: 'Passwords must match.' });
export const socialProfile = z.object({
  bio: z.string().trim().max(160).refine(value => !/[\p{Cc}\p{Cf}]/u.test(value), 'Use plain text for your bio.'),
  language: z.string().trim().max(24).regex(/^[\p{L}\p{M} -]*$/u, 'Use a language name.'),
  favoriteRooms: z.array(roomInput.shape.roomId).max(5).refine(rooms => new Set(rooms).size === rooms.length),
  sharePresence: z.boolean(),
});
export const profileUpdate = profile.extend(socialProfile.partial().shape).strict();
export const displayName = z.string().trim().min(3).max(30).refine(value => !/[\p{Cc}\p{Cf}]/u.test(value), 'Use plain text.');
export const accountProfileUpdate = socialProfile.partial().extend({
  nickname: displayName.optional(), avatar: profile.shape.avatar.optional(), profileTheme: z.enum(roomThemes).optional(),
  coverPreset: z.enum(profileCovers).nullable().optional(), useIllustration: z.literal(true).optional(),
}).strict();
export const sendInput = roomInput.extend({ clientMessageId: z.uuid(), content: z.string().trim().min(1).max(1000), replyTo: objectId.optional() });
export const reactionInput = roomInput.extend({ messageId: objectId, emoji: z.enum(emojis) });
export type Profile = z.infer<typeof profile>;
export type Guest = Profile & { guestId: string; photo?: string; settingsVersion?: number };
export type CardSettings = {
  profileTheme?: typeof roomThemes[number]; coverPreset?: typeof profileCovers[number]; coverPhoto?: string;
};
export type OwnProfile = Guest & CardSettings & Partial<z.infer<typeof socialProfile>> & {
  username?: string; recentRooms?: string[]; usernameChangedAt?: string; appearance?: AppearanceSettings; notifications?: NotificationSettings;
};
export type AccountSessionInfo = { current: boolean; lastUsedAt: string; expiresAt: string };
export type AccountSettings = { profile: OwnProfile; sessions: AccountSessionInfo[] };
export type Session = { guest: OwnProfile; accessToken: string; expiresAt: number };
export type Friendship = { id: string; status: 'pending' | 'accepted' | 'rejected' | 'cancelled'; incoming: boolean };
export type SocialPerson = Guest & CardSettings & {
  username?: string;
  accountType?: 'Account' | 'Guest';
  bio: string; language: string; favoriteRooms: string[]; online?: boolean;
  friendship: Friendship | null; blocked: boolean;
};
export type FriendsPage = { people: SocialPerson[]; cursor: string | null; pendingIncoming?: number };
export type Ack<T> = { ok: true; data: T } | { ok: false; error: { code: string; message: string } };
export type Junction = {
  slug: string; city: string; name: string; description: string; category: string; image: string;
  online: number; voice: number | null; lastActivityAt: string | null; createdAt?: string; full?: boolean;
  onlineAvatars?: Guest['avatar'][];
  topic?: string;
  kind?: 'custom' | 'direct' | 'group'; visibility?: 'public' | 'private'; capacity?: number; language?: string;
  protected?: boolean; theme?: typeof roomThemes[number]; owner?: boolean; canModerate?: boolean;
};
export type Conversation = { id: string; kind: 'direct' | 'group'; name: string; avatar: Profile['avatar']; members: Guest[];
  online?: boolean; owner: boolean; last?: { content: string; createdAt: string }; unread: number; peerRead?: string; blocked?: boolean; muted?: boolean };
export type MessageNotice = {
  id: string; roomId: string; kind: 'privateMessages' | 'groupMessages'; sender: Guest;
  groupName?: string; preview?: string; createdAt: string;
};
export type Message = {
  id: string; roomId: string; sender: Guest; clientMessageId: string; content: string;
  replyTo: { id: string; nickname: string; content: string } | null;
  reactions: Partial<Record<typeof emojis[number], string[]>>; createdAt: string; version: number; generation?: number; editedAt?: string; deleted?: boolean;
};
export type History = { messages: Message[]; nextCursor: string | null; generation: number };
export const voiceJoin = roomInput.extend({ directConsent: z.boolean(), matchId: guestIdentifier.optional(), screenCapable: z.boolean().optional() }).strict();
export const voiceMember = z.object({ peerId: guestIdentifier }).strict();
export const quickEmojis = ['❤️', '😂', '🔥', '👏', '😍', '👍', '😮', '🎉', '😢', '🙌'] as const;
export const quickReactionInput = voiceMember.extend({ emoji: z.enum(quickEmojis), eventId: guestIdentifier });
export type QuickReaction = { id: string; peerId: string; emoji: typeof quickEmojis[number] };
export const voiceSignal = z.object({
  peerId: guestIdentifier, target: guestIdentifier, signalId: guestIdentifier,
  signal: z.discriminatedUnion('type', [
    z.object({ type: z.literal('offer'), sdp: z.string().min(1).max(12000) }).strict(),
    z.object({ type: z.literal('answer'), sdp: z.string().min(1).max(12000) }).strict(),
    z.object({ type: z.literal('restart') }).strict(),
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
export const screenIdInput = voiceMember.extend({ shareId: guestIdentifier });
export const screenStartedInput = screenIdInput.extend({ audio: z.boolean() });
export type ScreenShare = { peerId: string; shareId: string; audio: boolean };
export type VoicePeer = Guest & { peerId: string; microphone: boolean; hand: boolean; screenCapable?: boolean };
export type VoiceSnapshot = { roomId: string; space: number; matchId?: string; ownPeerId: string; peers: VoicePeer[]; screen?: ScreenShare };
export type MatchState = { status: 'idle' | 'waiting' } |
  { status: 'offered' | 'active'; id: string; guest: Guest; expiresAt: number; accepted?: boolean };
type VoiceAck<T> = (response: Ack<T>) => void;
export type ClientEvents = {
  'session:renew': (input: { token: string }, ack: VoiceAck<null>) => void;
  'room:quick-reaction': (input: z.infer<typeof quickReactionInput>, ack: VoiceAck<null>) => void;
  'webrtc:join': (input: z.infer<typeof voiceJoin>, ack: VoiceAck<VoiceSnapshot>) => void;
  'webrtc:ready': (input: z.infer<typeof voiceMember>, ack: VoiceAck<VoiceSnapshot>) => void;
  'webrtc:leave': (input: z.infer<typeof voiceMember>, ack: VoiceAck<null>) => void;
  'webrtc:signal': (input: z.infer<typeof voiceSignal>, ack: VoiceAck<null>) => void;
  'webrtc:mic': (input: z.infer<typeof voiceMember> & { on: boolean }, ack: VoiceAck<null>) => void;
  'webrtc:hand': (input: z.infer<typeof voiceMember> & { up: boolean }, ack: VoiceAck<null>) => void;
  'screen:request': (input: z.infer<typeof voiceMember>, ack: VoiceAck<{ shareId: string }>) => void;
  'screen:started': (input: z.infer<typeof screenStartedInput>, ack: VoiceAck<null>) => void;
  'screen:stopped': (input: z.infer<typeof screenIdInput>, ack: VoiceAck<null>) => void;
  'match:queue': (input: z.infer<typeof roomInput> & { directConsent: boolean }, ack: VoiceAck<null>) => void;
  'match:accept': (input: { id: string; directConsent?: boolean }, ack: VoiceAck<null>) => void;
  'match:cancel': (input: Record<string, never>, ack: VoiceAck<null>) => void;
  'call:offer': (input: z.infer<typeof roomInput> & { directConsent: boolean }, ack: VoiceAck<null>) => void;
  'room:join': (input: z.infer<typeof roomInput>, ack: (response: Ack<Guest[]>) => void) => void;
  'room:leave': (input: z.infer<typeof roomInput>, ack: (response: Ack<null>) => void) => void;
  'message:send': (input: z.infer<typeof sendInput>, ack: (response: Ack<Message>) => void) => void;
  'message:reply': (input: z.infer<typeof sendInput>, ack: (response: Ack<Message>) => void) => void;
  'message:reaction': (input: z.infer<typeof reactionInput>, ack: (response: Ack<Message>) => void) => void;
  'chat:typing': (input: z.infer<typeof roomInput> & { typing: boolean }, ack: (response: Ack<null>) => void) => void;
};
export type ServerEvents = {
  'room:quick-reaction': (reaction: QuickReaction) => void;
  'social:updated': () => void;
  'profile:updated': (profile: Guest) => void;
  'account:updated': () => void;
  'notification:message': (event: MessageNotice) => void;
  'social:friend-request': (event: { guestId: string }) => void;
  'social:friend-accepted': (event: { guestId: string }) => void;
  'conversation:changed': (event: { roomId: string }) => void;
  'room:removed': (event: { roomId: string }) => void;
  'webrtc:peers': (snapshot: VoiceSnapshot) => void;
  'webrtc:signal': (event: { to: string; from: string; signal: z.infer<typeof voiceSignal>['signal'] }) => void;
  'webrtc:revoked': (event: { peerId: string; message: string }) => void;
  'match:state': (state: MatchState) => void;
  'room:participants': (event: { roomId: string; participants: Guest[]; voiceGuestIds?: string[] }) => void;
  'room:user-joined': (event: { roomId: string; guest: Guest }) => void;
  'room:user-left': (event: { roomId: string; guest: Guest }) => void;
  'message:new': (message: Message) => void;
  'message:reaction': (message: Message) => void;
  'message:updated': (message: Message) => void;
  'room:reset': (event: { roomId: string; generation: number }) => void;
  'chat:typing': (event: { roomId: string; guest: Guest; typing: boolean }) => void;
};
