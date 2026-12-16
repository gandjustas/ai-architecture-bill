import { createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { UnauthorizedError } from '../../shared/domain/errors';
import { Actor } from '../../shared/domain/ports';
import { PasswordHasher, TokenService } from '../application/ports/ports';

export class ScryptPasswordHasher implements PasswordHasher {
  hash(password: string): Promise<string> {
    const salt = randomBytes(16);
    return new Promise((resolve, reject) =>
      scrypt(password, salt, 64, (err, key) =>
        err ? reject(err) : resolve(`${salt.toString('hex')}:${key.toString('hex')}`)));
  }
  verify(password: string, stored: string): Promise<boolean> {
    const [saltHex, keyHex] = stored.split(':');
    return new Promise((resolve, reject) =>
      scrypt(password, Buffer.from(saltHex, 'hex'), 64, (err, key) =>
        err ? reject(err) : resolve(timingSafeEqual(key, Buffer.from(keyHex, 'hex')))));
  }
}

const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url');

/** Минимальный HS256 JWT без внешних библиотек. */
export class HmacTokenService implements TokenService {
  constructor(private readonly secret: string, private readonly ttlSeconds = 8 * 3600) {}

  issue(actor: Actor): string {
    const header = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
    const payload = b64(JSON.stringify({
      sub: actor.userId, role: actor.role, region: actor.region, exp: Math.floor(Date.now() / 1000) + this.ttlSeconds,
    }));
    return `${header}.${payload}.${this.sign(`${header}.${payload}`)}`;
  }

  verify(token: string): Actor {
    const parts = token.split('.');
    if (parts.length !== 3) throw new UnauthorizedError('Недействительный токен');
    const expected = Buffer.from(this.sign(`${parts[0]}.${parts[1]}`));
    const given = Buffer.from(parts[2]);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
      throw new UnauthorizedError('Недействительный токен');
    }
    const p = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    if (typeof p.exp !== 'number' || p.exp < Date.now() / 1000) throw new UnauthorizedError('Токен истёк');
    return { userId: p.sub, role: p.role, region: p.region ?? null };
  }

  private sign(data: string): string {
    return createHmac('sha256', this.secret).update(data).digest('base64url');
  }
}
