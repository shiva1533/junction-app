import { createHash } from 'node:crypto';
import { AppError } from './errors.js';
import { RoomBans } from './models.js';

export const conversationKinds: Array<'direct' | 'group'> = ['direct', 'group'];
export const publicJunctions = { kind: { $nin: conversationKinds }, visibility: { $ne: 'private' as const } };
export const roomUnavailable = () => new AppError(404, 'ROOM_NOT_FOUND', 'This Junction is unavailable.');
export const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
export const isConversation = (room: { kind?: string | null }) => room.kind === 'direct' || room.kind === 'group';
export const canManageRoom = (room: { creatorId?: string | null; moderatorIds?: string[] | null }, id: string) =>
  room.creatorId === id || !!room.moderatorIds?.includes(id);
export async function checkRoomBan(roomId: string, guestId: string) {
  if (await RoomBans.exists({ roomId, guestId, expiresAt: { $gt: new Date() } })) {
    throw new AppError(403, 'ROOM_RESTRICTED', 'You are temporarily restricted from this room.');
  }
}

function acceptable(width: number, height: number) { return width > 0 && height > 0 && width <= 2048 && height <= 2048; }

function jpegSize(bytes: Buffer) {
  if (!bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255])) || bytes.at(-2) !== 255 || bytes.at(-1) !== 217) return false;
  for (let offset = 2; offset + 4 < bytes.length;) {
    if (bytes[offset++] !== 255) return false;
    while (bytes[offset] === 255) offset++;
    const marker = bytes[offset++];
    if (marker === 218 || offset + 2 > bytes.length) return false;
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length > bytes.length) return false;
    if ([192, 193, 194].includes(marker)) {
      return length >= 8 && acceptable(bytes.readUInt16BE(offset + 5), bytes.readUInt16BE(offset + 3));
    }
    offset += length;
  }
  return false;
}

function webpSize(bytes: Buffer) {
  if (bytes.length < 30 || bytes.subarray(0, 4).toString() !== 'RIFF' || bytes.subarray(8, 12).toString() !== 'WEBP' ||
      bytes.readUInt32LE(4) !== bytes.length - 8) return false;
  const kind = bytes.subarray(12, 16).toString();
  if (kind === 'VP8X') return !(bytes[20] & 2) && acceptable(1 + bytes.readUIntLE(24, 3), 1 + bytes.readUIntLE(27, 3));
  if (kind === 'VP8L' && bytes[20] === 47) {
    const dimensions = bytes.readUInt32LE(21);
    return acceptable(1 + (dimensions & 16383), 1 + (dimensions >>> 14 & 16383));
  }
  return kind === 'VP8 ' && bytes.subarray(23, 26).equals(Buffer.from([157, 1, 42])) &&
    acceptable(bytes.readUInt16LE(26) & 16383, bytes.readUInt16LE(28) & 16383);
}

export function validateCover(value?: string) {
  if (!value) return;
  const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match) throw new AppError(400, 'INVALID_COVER', 'Choose a JPG, PNG or WebP image.');
  const bytes = Buffer.from(match[2], 'base64');
  const valid = bytes.length >= 16 && bytes.length <= 96 * 1024 && bytes.toString('base64') === match[2] && (
    match[1] === 'jpeg' ? jpegSize(bytes)
      : match[1] === 'png' ? bytes.length >= 45 && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) &&
        bytes.subarray(12, 16).toString() === 'IHDR' && bytes.subarray(-8, -4).toString() === 'IEND' &&
        acceptable(bytes.readUInt32BE(16), bytes.readUInt32BE(20))
      : webpSize(bytes)
  );
  if (!valid) throw new AppError(400, 'INVALID_COVER', 'Choose a valid JPG, PNG or WebP under 96 KiB.');
  return value;
}
