import { crc32, deflateSync } from 'node:zlib';
import { photoDimensions, type PhotoKind } from '@junction/shared';
import { AppError } from './errors.js';
import { Guests, ProfileImages } from './models.js';

function chunk(name: string, data: Buffer) {
  const result = Buffer.alloc(data.length + 12);
  result.writeUInt32BE(data.length);
  result.write(name, 4, 'ascii');
  data.copy(result, 8);
  result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4);
  return result;
}

// Encode only fixed-size RGB pixels. No supplied codecs, metadata or markup are served.
export function encodePhoto(kind: PhotoKind, input: unknown) {
  const [width, height] = photoDimensions[kind];
  const stride = width * 3;
  if (!Buffer.isBuffer(input) || input.length !== stride * height) {
    throw new AppError(400, 'PHOTO_INVALID', 'The cropped image could not be processed.');
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const scanlines = Buffer.alloc((stride + 1) * height);
  for (let row = 0; row < height; row++) {
    input.copy(scanlines, row * (stride + 1) + 1, row * stride, (row + 1) * stride);
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(scanlines)), chunk('IEND', Buffer.alloc(0))]);
}

export async function pruneProfileImages() {
  // A grace period protects uploads that are being attached to their profile.
  const unused = await ProfileImages.aggregate<{ _id: unknown }>([
    { $match: { createdAt: { $lt: new Date(Date.now() - 3_600_000) } } },
    { $project: { imageId: 1, guestId: 1 } },
    { $lookup: { from: Guests.collection.name, localField: 'guestId', foreignField: 'guestId', as: 'owner',
      pipeline: [{ $match: { sessionStatus: 'active' } }, { $project: { _id: 0, photo: 1, coverPhoto: 1 } }] } },
    { $match: { $expr: { $and: [{ $not: [{ $in: ['$imageId', '$owner.photo'] }] },
      { $not: [{ $in: ['$imageId', '$owner.coverPhoto'] }] }] } } },
    { $limit: 100 }, { $project: { _id: 1 } },
  ]);
  if (unused.length) await ProfileImages.deleteMany({ _id: { $in: unused.map(row => row._id) } });
}
