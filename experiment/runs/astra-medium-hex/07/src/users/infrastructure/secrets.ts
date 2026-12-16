import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { Secrets } from '../application';

const derive = promisify(scrypt);
export class NodeSecrets implements Secrets {
  async hash(password: string) {
    const salt = randomBytes(16).toString('hex');
    const key = await derive(password, salt, 64) as Buffer;
    return salt + ':' + key.toString('hex');
  }
  async verify(password: string, encoded: string) {
    const [salt, hex] = encoded.split(':');
    const key = await derive(password, salt, 64) as Buffer;
    return timingSafeEqual(key, Buffer.from(hex, 'hex'));
  }
  token() { return randomBytes(32).toString('hex'); }
  digest(token: string) { return createHash('sha256').update(token).digest('hex'); }
}
