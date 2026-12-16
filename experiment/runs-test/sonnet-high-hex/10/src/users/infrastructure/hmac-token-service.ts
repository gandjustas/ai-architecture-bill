import { createHmac, timingSafeEqual } from 'node:crypto';
import { Clock } from '../../shared/kernel/ports';
import { isRole } from '../../shared/kernel/principal';
import { TokenClaims, TokenService } from '../application/ports';

interface Claims {
  sub: string;
  role: TokenClaims['role'];
  exp: number; // unix seconds
}

const b64 = (buffer: Buffer | string) => Buffer.from(buffer).toString('base64url');

/** Minimal HS256-style signed token (header-less): base64url(claims).base64url(hmac). */
export class HmacTokenService implements TokenService {
  constructor(
    private readonly secret: string,
    private readonly clock: Clock,
    private readonly ttlSeconds = 24 * 60 * 60,
  ) {}

  issue(vouched: TokenClaims): string {
    const claims: Claims = {
      sub: vouched.userId,
      role: vouched.role,
      exp: Math.floor(this.clock.now().getTime() / 1000) + this.ttlSeconds,
    };
    const body = b64(JSON.stringify(claims));
    return `${body}.${this.sign(body)}`;
  }

  verify(token: string): TokenClaims | null {
    const [body, signature, extra] = token.split('.');
    if (!body || !signature || extra !== undefined) {
      return null;
    }
    const expected = Buffer.from(this.sign(body));
    const actual = Buffer.from(signature);
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      return null;
    }
    try {
      const claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Claims;
      if (typeof claims.sub !== 'string' || !isRole(claims.role)) {
        return null;
      }
      if (claims.exp * 1000 <= this.clock.now().getTime()) {
        return null;
      }
      return { userId: claims.sub, role: claims.role };
    } catch {
      return null;
    }
  }

  private sign(body: string): string {
    return b64(createHmac('sha256', this.secret).update(body).digest());
  }
}
