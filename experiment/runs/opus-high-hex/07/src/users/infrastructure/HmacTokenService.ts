import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Clock } from '../../shared/application/ports';
import { isRole } from '../../shared/domain/Role';
import type { IssuedToken, TokenClaims, TokenService } from '../application/ports';

interface TokenPayload {
  sub: unknown;
  role: unknown;
  exp: unknown;
}

const HEADER = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');

/** JWT (HS256) на встроенном crypto: подпись, проверка подписи и срока действия. */
export class HmacTokenService implements TokenService {
  constructor(
    private readonly secret: string,
    private readonly ttlSeconds: number,
    private readonly clock: Clock,
  ) {
    if (secret.length < 32) throw new Error('Token secret must be at least 32 characters long');
  }

  async issue(claims: TokenClaims): Promise<IssuedToken> {
    const issuedAt = Math.floor(this.clock.now().getTime() / 1000);
    const exp = issuedAt + this.ttlSeconds;
    const payload = Buffer.from(JSON.stringify({ sub: claims.userId, role: claims.role, iat: issuedAt, exp })).toString(
      'base64url',
    );
    const unsigned = `${HEADER}.${payload}`;
    return { token: `${unsigned}.${this.sign(unsigned)}`, expiresAt: new Date(exp * 1000) };
  }

  async verify(token: string): Promise<TokenClaims | null> {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [header, payloadB64, signature] = parts as [string, string, string];
    if (header !== HEADER) return null;

    const expected = Buffer.from(this.sign(`${header}.${payloadB64}`));
    const actual = Buffer.from(signature);
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;

    let payload: TokenPayload;
    try {
      payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as TokenPayload;
    } catch {
      return null;
    }
    if (typeof payload.sub !== 'string' || typeof payload.exp !== 'number') return null;
    if (!isRole(payload.role)) return null;
    if (payload.exp <= Math.floor(this.clock.now().getTime() / 1000)) return null;
    return { userId: payload.sub, role: payload.role };
  }

  private sign(data: string): string {
    return createHmac('sha256', this.secret).update(data).digest('base64url');
  }
}
