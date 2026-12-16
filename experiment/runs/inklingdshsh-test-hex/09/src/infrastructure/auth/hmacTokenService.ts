import { createHmac, timingSafeEqual } from 'node:crypto';
import type { TokenPayload, TokenService } from '../../contexts/users/ports/tokenService.js';
import { isUserRole } from '../../contexts/users/domain/user.js';

const DEFAULT_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days

/** Stateless HMAC-signed token. Format: base64url(payloadJson).base64url(signature). */
export class HmacTokenService implements TokenService {
  constructor(
    private readonly secret: string,
    private readonly ttlSeconds: number = DEFAULT_TTL_SECONDS,
  ) {}

  private sign(data: string): string {
    return createHmac('sha256', this.secret).update(data).digest('base64url');
  }

  issue(payload: TokenPayload): string {
    const body = {
      ...payload,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + this.ttlSeconds,
    };
    const encoded = Buffer.from(JSON.stringify(body), 'utf8').toString('base64url');
    const signature = this.sign(encoded);
    return `${encoded}.${signature}`;
  }

  verify(token: string): TokenPayload | null {
    try {
      const [encoded, signature] = token.split('.');
      if (!encoded || !signature) return null;
      const expected = this.sign(encoded);
      const a = Buffer.from(signature);
      const b = Buffer.from(expected);
      if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

      const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Record<string, unknown>;
      const exp = typeof payload.exp === 'number' ? payload.exp : 0;
      if (exp < Math.floor(Date.now() / 1000)) return null;
      const userId = payload.userId;
      const email = payload.email;
      const role = payload.role;
      // Region is optional — tokens issued before it existed verify fine.
      const region = typeof payload.region === 'string' ? payload.region : null;
      if (typeof userId !== 'string' || typeof email !== 'string' || !isUserRole(role)) {
        return null;
      }
      return { userId, email, role, region };
    } catch {
      return null;
    }
  }
}
