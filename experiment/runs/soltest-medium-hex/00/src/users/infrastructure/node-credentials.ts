import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { Credentials } from '../ports';

const derive = promisify(scrypt);
const KEY_LENGTH = 64;

export class NodeCredentials implements Credentials {
  async hashPassword(password: string): Promise<string> {
    const salt = randomBytes(16).toString('hex');
    const key = await derive(password, salt, KEY_LENGTH) as Buffer;
    return `${salt}:${key.toString('hex')}`;
  }

  async verifyPassword(password: string, hash: string): Promise<boolean> {
    const [salt, encoded] = hash.split(':');
    const expected = Buffer.from(encoded, 'hex');
    const key = await derive(password, salt, KEY_LENGTH) as Buffer;
    return expected.length === key.length && timingSafeEqual(expected, key);
  }

  newToken(): string {
    return randomBytes(32).toString('base64url');
  }

  hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }
}
