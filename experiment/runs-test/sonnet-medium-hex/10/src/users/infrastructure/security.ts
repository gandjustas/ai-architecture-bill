import { createHmac, randomBytes, scrypt, timingSafeEqual } from 'crypto';
import { Actor, ROLES } from '../../shared/domain/actor';
import { PasswordHasher, TokenService } from '../application/ports';

const scryptAsync = (p: string, salt: Buffer) =>
  new Promise<Buffer>((res, rej) => scrypt(p, salt, 64, (e, k) => (e ? rej(e) : res(k))));

export class ScryptPasswordHasher implements PasswordHasher {
  async hash(password: string): Promise<string> {
    const salt = randomBytes(16);
    return `${salt.toString('hex')}:${(await scryptAsync(password, salt)).toString('hex')}`;
  }
  async verify(password: string, hash: string): Promise<boolean> {
    const [s, k] = hash.split(':');
    if (!s || !k) return false;
    const expected = Buffer.from(k, 'hex');
    const actual = await scryptAsync(password, Buffer.from(s, 'hex'));
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  }
}

export class HmacTokenService implements TokenService {
  constructor(private secret: string, private ttlSeconds = 24 * 3600) {}
  issue(actor: Actor): string {
    const body = Buffer.from(JSON.stringify({ ...actor, exp: Math.floor(Date.now() / 1000) + this.ttlSeconds })).toString('base64url');
    return `${body}.${this.sign(body)}`;
  }
  verify(token: string): Actor | null {
    const [body, sig] = token.split('.');
    if (!body || !sig) return null;
    const expected = Buffer.from(this.sign(body));
    const given = Buffer.from(sig);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
    try {
      const c = JSON.parse(Buffer.from(body, 'base64url').toString());
      if (typeof c.exp !== 'number' || c.exp < Date.now() / 1000) return null;
      if (typeof c.userId !== 'string' || !ROLES.includes(c.role)) return null;
      return { userId: c.userId, role: c.role, region: typeof c.region === 'string' ? c.region : null };
    } catch { return null; }
  }
  private sign(body: string) { return createHmac('sha256', this.secret).update(body).digest('base64url'); }
}
