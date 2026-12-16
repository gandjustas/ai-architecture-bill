import { createHmac, timingSafeEqual } from 'node:crypto';
import { Actor, isRole } from '../../../shared/actor';
import { TokenService } from '../application/ports';

interface TokenPayload {
  sub: string;
  role: string;
  region: string | null;
  exp: number;
}

export class HmacTokenService implements TokenService {
  constructor(
    private readonly secret: string,
    private readonly ttlSeconds = 24 * 60 * 60,
  ) {}

  issue(actor: Actor): string {
    const payload: TokenPayload = {
      sub: actor.userId,
      role: actor.role,
      region: actor.region,
      exp: Math.floor(Date.now() / 1000) + this.ttlSeconds,
    };
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return `${body}.${this.sign(body)}`;
  }

  verify(token: string): Actor | null {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [body, signature] = parts;
    const expected = Buffer.from(this.sign(body));
    const actual = Buffer.from(signature);
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
    try {
      const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as TokenPayload;
      if (typeof payload.sub !== 'string' || !isRole(payload.role)) return null;
      if (payload.region !== null && typeof payload.region !== 'string') return null;
      if (typeof payload.exp !== 'number' || payload.exp < Math.floor(Date.now() / 1000)) return null;
      return { userId: payload.sub, role: payload.role, region: payload.region };
    } catch {
      return null;
    }
  }

  private sign(body: string): string {
    return createHmac('sha256', this.secret).update(body).digest('base64url');
  }
}
