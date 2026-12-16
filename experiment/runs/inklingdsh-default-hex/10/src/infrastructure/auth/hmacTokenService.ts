import { createHmac, timingSafeEqual } from 'crypto';
import { AuthTokenService } from '../../application/users/ports/authToken';

interface TokenPayload {
  readonly userId: string;
  readonly email: string;
  readonly role: string;
  readonly region: string | null;
  readonly iat: number;
  readonly exp: number;
}

/**
 * HMAC-signed token service (compact JWT-like). Format:
 *   base64url(header).base64url(payload).base64url(hmac)
 * with header `{"alg":"HS256","typ":"JWT"}`. No external dependencies.
 */
export class HmacTokenService implements AuthTokenService {
  constructor(
    private readonly secret: string,
    private readonly ttlSeconds: number = 86400,
  ) {}

  issue(payload: { userId: string; email: string; role: string; region?: string | null }): string {
    const now = Math.floor(Date.now() / 1000);
    const full: TokenPayload = {
      userId: payload.userId,
      email: payload.email,
      role: payload.role,
      region: payload.region ?? null,
      iat: now,
      exp: now + this.ttlSeconds,
    };
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const body = Buffer.from(JSON.stringify(full)).toString('base64url');
    const sig = createHmac('sha256', this.secret).update(`${header}.${body}`).digest('base64url');
    return `${header}.${body}.${sig}`;
  }

  async verify(token: string): Promise<{ userId: string; email: string; role: string; region: string | null }> {
    const parts = token.split('.');
    if (parts.length !== 3) throw new Error('Invalid token format');
    const [header, body, sig] = parts as [string, string, string];
    const expected = createHmac('sha256', this.secret).update(`${header}.${body}`).digest('base64url');
    const sigBuf = Buffer.from(sig);
    const expectedBuf = Buffer.from(expected);
    if (sigBuf.length !== expectedBuf.length || !timingSafeEqual(sigBuf, expectedBuf)) {
      throw new Error('Invalid token signature');
    }
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as TokenPayload;
    if (typeof payload.exp !== 'number' || payload.exp < Math.floor(Date.now() / 1000)) {
      throw new Error('Token expired');
    }
    return { userId: payload.userId, email: payload.email, role: payload.role, region: payload.region ?? null };
  }
}
