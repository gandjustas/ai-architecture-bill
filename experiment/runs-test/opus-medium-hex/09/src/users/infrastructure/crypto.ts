import { createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { Actor } from '../../shared/domain/actor';
import { PasswordHasher, TokenService } from '../application/ports';

const scryptAsync = promisify(scrypt) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

export class ScryptPasswordHasher implements PasswordHasher {
  async hash(password: string): Promise<string> {
    const salt = randomBytes(16);
    const key = await scryptAsync(password, salt, 64);
    return ['scrypt', salt.toString('hex'), key.toString('hex')].join(':');
  }

  async verify(password: string, stored: string): Promise<boolean> {
    const [scheme, saltHex, keyHex] = stored.split(':');
    if (scheme !== 'scrypt' || !saltHex || !keyHex) return false;
    const expected = Buffer.from(keyHex, 'hex');
    const actual = await scryptAsync(password, Buffer.from(saltHex, 'hex'), expected.length);
    return timingSafeEqual(expected, actual);
  }
}

/** Compact HMAC-SHA256 signed token: base64url(payload).base64url(signature). */
export class HmacTokenService implements TokenService {
  constructor(
    private readonly secret: string,
    private readonly ttlSeconds = 60 * 60 * 24,
  ) {}

  issue(actor: Actor): string {
    const claims = { sub: actor.userId, exp: Math.floor(Date.now() / 1000) + this.ttlSeconds };
    const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
    return `${payload}.${this.sign(payload)}`;
  }

  verify(token: string): { userId: string } | null {
    const [payload, signature] = token.split('.');
    if (!payload || !signature) return null;
    const expected = Buffer.from(this.sign(payload));
    const actual = Buffer.from(signature);
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
    try {
      const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      if (typeof claims.exp !== 'number' || claims.exp < Date.now() / 1000) return null;
      if (typeof claims.sub !== 'string') return null;
      // Role and region are not trusted from the token: they are re-read from storage on every request.
      return { userId: claims.sub };
    } catch {
      return null;
    }
  }

  private sign(payload: string): string {
    return createHmac('sha256', this.secret).update(payload).digest('base64url');
  }
}
