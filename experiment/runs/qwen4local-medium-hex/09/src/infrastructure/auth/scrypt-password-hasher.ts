import { randomBytes, scryptSync, timingSafeEqual } from 'crypto';
import { PasswordHasher } from '../../contexts/users/application/ports';

/**
 * Infrastructure: хэширование паролей через встроенный модуль Node.js crypto (scrypt).
 * Формат хэша: <salt-hex>:<hash-hex>. Домен о алгоритме не знает.
 */
export class ScryptPasswordHasher implements PasswordHasher {
  private readonly keyLength = 64;

  async hash(password: string): Promise<string> {
    const salt = randomBytes(16);
    const hash = scryptSync(password, salt, this.keyLength);
    return `${salt.toString('hex')}:${hash.toString('hex')}`;
  }

  async compare(password: string, stored: string): Promise<boolean> {
    const [saltHex, hashHex] = stored.split(':');
    if (!saltHex || !hashHex) return false;
    const expected = Buffer.from(hashHex, 'hex');
    const actual = scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length);
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  }
}
