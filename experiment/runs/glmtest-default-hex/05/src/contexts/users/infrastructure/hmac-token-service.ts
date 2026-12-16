import { createHmac, timingSafeEqual } from 'node:crypto';
import { TokenPayload, TokenService } from '../domain/ports';
import { parseUserRole } from '../domain/user';

interface TokenBody {
  sub: string;
  role: string;
  exp: number;
}

/**
 * Stateless signed-token adapter (HMAC-SHA256 over a base64url payload,
 * JWT-like format) implemented with the Node.js standard library only.
 */
export class HmacTokenService implements TokenService {
  constructor(private readonly secret: string) {}

  issue(payload: TokenPayload, ttlSeconds: number): string {
    const body: TokenBody = {
      sub: payload.userId,
      role: payload.role,
      exp: Math.floor(Date.now() / 1000) + ttlSeconds,
    };
    const encoded = Buffer.from(JSON.stringify(body)).toString('base64url');
    const signature = createHmac('sha256', this.secret).update(encoded).digest('base64url');
    return `${encoded}.${signature}`;
  }

  verify(token: string): TokenPayload | null {
    const parts = token.split('.');
    if (parts.length !== 2) {
      return null;
    }
    const [encoded, signature] = parts;
    const expected = createHmac('sha256', this.secret).update(encoded).digest();
    const actual = Buffer.from(signature, 'base64url');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      return null;
    }
    let body: TokenBody;
    try {
      body = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as TokenBody;
    } catch {
      return null;
    }
    if (typeof body.exp !== 'number' || body.exp * 1000 <= Date.now()) {
      return null;
    }
    const role = parseUserRole(body.role);
    if (!role || typeof body.sub !== 'string') {
      return null;
    }
    return { userId: body.sub, role };
  }
}
