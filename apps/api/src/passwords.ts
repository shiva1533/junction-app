import { argon2, randomBytes, timingSafeEqual } from 'node:crypto';
import { AppError } from './errors.js';

const dummy = Buffer.alloc(16);
let running = 0;
function derive(password: string, nonce: Buffer) {
  if (running >= 4) throw new AppError(429, 'AUTH_BUSY', 'Sign-in is busy. Try again shortly.');
  running++;
  return new Promise<Buffer>((resolve, reject) => {
    argon2('argon2id', { message: password, nonce, parallelism: 1, tagLength: 32, memory: 19456, passes: 2 },
      (error, result) => error ? reject(error) : resolve(result));
  }).finally(() => { running--; });
}
export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  return 'argon2id-v1:' + salt.toString('hex') + ':' + (await derive(password, salt)).toString('hex');
}
export async function verifyPassword(password: string, stored?: string | null) {
  const parsed = /^argon2id-v1:([a-f0-9]{32}):([a-f0-9]{64})$/.exec(stored ?? '');
  const result = await derive(password, parsed ? Buffer.from(parsed[1], 'hex') : dummy);
  return !!parsed && timingSafeEqual(result, Buffer.from(parsed[2], 'hex'));
}
