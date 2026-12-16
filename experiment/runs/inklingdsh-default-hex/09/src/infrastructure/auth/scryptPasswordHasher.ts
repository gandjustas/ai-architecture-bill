import { scrypt as _scrypt, randomBytes, timingSafeEqual } from 'crypto';
import { promisify } from 'util';
import { PasswordHasher } from '../../application/users/ports/passwordHasher';

const scrypt = promisify(_scrypt);

const KEYLEN = 64;
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1 };

/**
 * Password hasher based on Node's built-in scrypt.
 * Stored format: `scrypt$N$r$p$salt$hash` (all base64/hex encoded).
 */
export class ScryptPasswordHasher implements PasswordHasher {
  async hash(plain: string): Promise<string> {
    const salt = randomBytes(16);
    const derived = (await scrypt(plain, salt, KEYLEN, SCRYPT_OPTIONS)) as Buffer;
    return `scrypt$${SCRYPT_OPTIONS.N}$${SCRYPT_OPTIONS.r}$${SCRYPT_OPTIONS.p}$${salt.toString('hex')}$${derived.toString('hex')}`;
  }

  async verify(plain: string, hash: string): Promise<boolean> {
    try {
      const [scheme, nStr, rStr, pStr, saltHex, hashHex] = hash.split('$');
      if (scheme !== 'scrypt' || !nStr || !rStr || !pStr || !saltHex || !hashHex) return false;
      const salt = Buffer.from(saltHex, 'hex');
      const expected = Buffer.from(hashHex, 'hex');
      const derived = (await scrypt(plain, salt, KEYLEN, {
        N: Number(nStr),
        r: Number(rStr),
        p: Number(pStr),
      })) as Buffer;
      if (derived.length !== expected.length) return false;
      return timingSafeEqual(derived, expected);
    } catch {
      return false;
    }
  }
}
