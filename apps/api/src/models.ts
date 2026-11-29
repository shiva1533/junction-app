import { Schema, model } from 'mongoose';
import { avatars, emojis, roomThemes, profileCovers } from '@junction/shared';

const base = { timestamps: true, versionKey: false } as const;
export const Guests = model('GuestUser', new Schema({
  guestId: { type: String, required: true, unique: true }, nickname: { type: String, required: true },
  avatar: { type: String, enum: [...avatars], required: true },
  bio: { type: String, default: '' },
  language: { type: String, default: '' },
  favoriteRooms: { type: [String], default: [] },
  sharePresence: { type: Boolean, default: false },
  sessionStatus: { type: String, enum: ['active', 'revoked'], default: 'active', required: true },
  username: { type: String, unique: true, sparse: true },
  usernameChangedAt: Date,
  photo: String, coverPhoto: String,
  profileTheme: { type: String, enum: [...roomThemes] },
  coverPreset: { type: String, enum: [...profileCovers] },
  appearance: { type: Object, default: undefined },
  notifications: { type: Object, default: undefined },
  passwordHash: { type: String, select: false },
  recoveryHash: { type: String, select: false },
  credentialVersion: { type: Number, default: 0 },
  settingsVersion: { type: Number, default: 0 },
  recentRooms: { type: [String], default: [] },
  lastActiveAt: { type: Date, required: true }, expiresAt: { type: Date, expires: 0 },
}, base));
export const Sessions = model('GuestSession', new Schema({
  guestId: { type: String, required: true, index: true }, sessionId: { type: String, required: true, unique: true },
  refreshTokenHash: { type: String, required: true }, tokenFamilyId: { type: String, required: true },
  previousRefreshTokenHash: { type: String, select: false },
  expiresAt: { type: Date, required: true, expires: 0 }, revokedAt: { type: Date, default: null },
  lastUsedAt: { type: Date, required: true },
  credentialVersion: { type: Number, default: 0 },
}, base));
export const Junctions = model('Junction', new Schema({
  name: { type: String, required: true }, slug: { type: String, required: true, unique: true },
  description: { type: String, default: '' }, category: { type: String, required: true },
  city: { type: String, required: true }, image: { type: String, required: true },
  isActive: { type: Boolean, default: true, required: true }, lastActivityAt: { type: Date, default: null },
  chatGeneration: { type: Number, default: 0 }, chatEmptyAt: { type: Date, default: null },
  chatPurgeThrough: { type: Number, default: -1 },
  chatCleared: { type: Boolean, default: false },
  topic: { type: String, default: '' },
  slowModeSeconds: { type: Number, default: 0 },
  kind: { type: String, enum: ['custom', 'direct', 'group'] },
  creatorId: { type: String, index: true },
  visibility: { type: String, enum: ['public', 'private'] },
  status: { type: String, enum: ['active', 'empty', 'closed', 'expired'] },
  capacity: Number, language: String, theme: String,
  protected: { type: Boolean, default: false }, passwordHash: { type: String, select: false },
  coverImage: { type: String, select: false }, inviteHash: { type: String, select: false }, inviteBypass: Boolean,
  inviteExpiresAt: Date, expiresAt: Date, emptyAt: Date,
  memberIds: { type: [String], default: undefined },
  moderatorIds: { type: [String], default: undefined },
  directKey: { type: String, unique: true, sparse: true },
  avatar: { type: String, enum: [...avatars] },
}, base));
Junctions.schema.index({ kind: 1, visibility: 1, isActive: 1, city: 1 });
Junctions.schema.index({ memberIds: 1, isActive: 1, lastActivityAt: -1 });
const membership = new Schema({
  roomId: { type: String, required: true }, userId: { type: String, required: true },
  status: { type: String, enum: ['joined', 'left'], required: true },
  joinedAt: { type: Date, required: true }, lastActiveAt: { type: Date, required: true },
  leftAt: { type: Date, default: null },
  lastReadId: String,
  muted: Boolean,
}, base);
membership.index({ roomId: 1, userId: 1 }, { unique: true });
membership.index({ userId: 1, status: 1 });
export const Memberships = model('RoomMembership', membership);

const sender = new Schema({
  guestId: { type: String, required: true }, nickname: { type: String, required: true },
  avatar: { type: String, enum: [...avatars], required: true },
}, { _id: false });
const reply = new Schema({
  id: { type: String, required: true }, nickname: { type: String, required: true },
  // Reply text is resolved from the original message so removals take effect.
  content: { type: String, default: '' },
}, { _id: false });
const reaction = new Schema({
  guestId: { type: String, required: true }, emoji: { type: String, enum: [...emojis], required: true },
}, { _id: false });
const message = new Schema({
  roomId: { type: String, required: true }, senderId: { type: String, required: true },
  sender: { type: sender, required: true }, clientMessageId: { type: String, required: true },
  content: { type: String, required: true }, replyTo: { type: reply, default: null },
  reactions: { type: [reaction], default: [] }, isDeleted: { type: Boolean, default: false },
  version: { type: Number, default: 0, required: true },
  generation: { type: Number, default: 0 },
  editedAt: { type: Date },
}, base);
message.index({ roomId: 1, isDeleted: 1, _id: -1 });
message.index({ roomId: 1, senderId: 1, clientMessageId: 1 }, { unique: true });
message.index({ roomId: 1, generation: 1, _id: -1 });
export const Messages = model('Message', message);
const friendship = new Schema({
  normalizedPairKey: { type: String, required: true, unique: true },
  requesterId: { type: String, required: true },
  recipientId: { type: String, required: true },
  status: { type: String, enum: ['pending', 'accepted', 'rejected', 'cancelled'], required: true },
  blockedBy: { type: [String], default: [] },
  revision: { type: Number, required: true },
  acceptedAt: { type: Date, default: null },
  requestedAt: { type: Date, default: null },
  requestId: { type: String, unique: true, sparse: true },
  expiresAt: { type: Date, expires: 0 },
}, base);
friendship.index({ requesterId: 1, status: 1, _id: -1 });
friendship.index({ recipientId: 1, status: 1, _id: -1 });
friendship.index({ blockedBy: 1, _id: -1 });
export const Friendships = model('Friendship', friendship);
const restriction = new Schema({
  roomId: { type: String, required: true }, guestId: { type: String, required: true },
  moderatorId: { type: String, required: true }, action: { type: String, enum: ['kick', 'ban'], required: true },
  expiresAt: { type: Date, required: true, expires: 0 },
}, base);
restriction.index({ roomId: 1, guestId: 1 }, { unique: true });
export const VoiceRestrictions = model('VoiceRestriction', restriction);
const report = new Schema({
  roomId: { type: String, required: true }, targetId: { type: String, required: true },
  reporterId: { type: String, required: true }, reason: { type: String, required: true },
  messageId: { type: String }, evidence: { type: String }, expiresAt: { type: Date, expires: 0 },
}, base);
report.index({ roomId: 1, _id: -1 });
export const VoiceReports = model('VoiceReport', report);
const roomBan = new Schema({ roomId: { type: String, required: true }, guestId: { type: String, required: true },
  expiresAt: { type: Date, required: true, expires: 0 } }, base);
roomBan.index({ roomId: 1, guestId: 1 }, { unique: true });
export const RoomBans = model('RoomBan', roomBan);
export const ProfileImages = model('ProfileImage', new Schema({
  imageId: { type: String, unique: true, required: true }, bytes: { type: Buffer, required: true },
  guestId: { type: String, required: true }, kind: { type: String, enum: ['avatar', 'cover'], required: true },
  createdAt: { type: Date, default: Date.now, index: true },
}, { versionKey: false }));
export const AccountFeedback = model('AccountFeedback', new Schema({
  guestId: { type: String, required: true }, content: { type: String, required: true },
  expiresAt: { type: Date, required: true, expires: 0 },
}, base));
export const models = [Guests, Sessions, Junctions, Memberships, Messages, Friendships, VoiceRestrictions, VoiceReports,
  RoomBans, ProfileImages, AccountFeedback] as const;
