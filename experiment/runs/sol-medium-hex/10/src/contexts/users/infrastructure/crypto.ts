import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { PasswordHasher, SessionTokens } from '../application/ports.js';

const deriveKey = promisify(scrypt);
const KEY_LENGTH = 64;

export const passwords: PasswordHasher = {
  async hash(password) {
    const salt = randomBytes(16).toString('hex');
    const key = await deriveKey(password, salt, KEY_LENGTH) as Buffer;
    return `${salt}:${key.toString('hex')}`;
  },

  async matches(password, hash) {
    const [salt, hexKey] = hash.split(':');
    const validHash = /^[a-f0-9]{32}$/.test(salt) && /^[a-f0-9]{128}$/.test(hexKey ?? '');
    const key = await deriveKey(password, validHash ? salt : '0'.repeat(32), KEY_LENGTH) as Buffer;
    const expected = validHash ? Buffer.from(hexKey, 'hex') : Buffer.alloc(KEY_LENGTH);
    const equal = timingSafeEqual(key, expected);
    return validHash && equal;
  },
};

export const sessionTokens: SessionTokens = {
  issue: () => randomBytes(32).toString('hex'),
  hash: token => createHash('sha256').update(token).digest('hex'),
};
