import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { PasswordHasher } from '../../contexts/users/ports/passwordHasher.js';

const scrypt = promisify(scryptCb) as (
  password: string,
  salt: string,
  keylen: number,
) => Promise<Buffer>;

const KEYLEN = 64;
const SCRYPT_SALT_BYTES = 16;

/** scrypt password hashing (Node crypto, no external deps). */
export class ScryptPasswordHasher implements PasswordHasher {
  async hash(password: string): Promise<string> {
    const salt = randomBytes(SCRYPT_SALT_BYTES).toString('hex');
    const derived = await scrypt(password, salt, KEYLEN);
    return `scrypt$${salt}$${derived.toString('hex')}`;
  }

  async verify(password: string, hash: string): Promise<boolean> {
    try {
      const [scheme, salt, hex] = hash.split('$');
      if (scheme !== 'scrypt' || !salt || !hex) return false;
      const derived = await scrypt(password, salt, KEYLEN);
      const expected = Buffer.from(hex, 'hex');
      return derived.length === expected.length && timingSafeEqual(derived, expected);
    } catch {
      return false;
    }
  }
}
