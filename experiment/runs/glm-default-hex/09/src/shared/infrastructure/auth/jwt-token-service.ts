import { createHmac, timingSafeEqual } from 'node:crypto';
import { isActorRole } from '../../domain/actor';
import { AccessTokenClaims, TokenService } from '../../application/ports/token-service';

interface TokenPayload extends AccessTokenClaims {
  exp: number;
}

function base64url(value: Buffer): string {
  return value.toString('base64url');
}

/**
 * Adapter: minimal HS256 JWT implementation on top of node:crypto.
 * Replaces jsonwebtoken; the TokenService port keeps the domain decoupled.
 */
export class Hs256TokenService implements TokenService {
  constructor(
    private readonly secret: string,
    private readonly ttlSeconds = 60 * 60 * 24,
  ) {}

  issue(claims: AccessTokenClaims): string {
    const header = base64url(Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
    const exp = Math.floor(Date.now() / 1000) + this.ttlSeconds;
    const body = base64url(
      Buffer.from(
        JSON.stringify({ userId: claims.userId, role: claims.role, region: claims.region, exp }),
      ),
    );
    const signature = base64url(this.sign(`${header}.${body}`));
    return `${header}.${body}.${signature}`;
  }

  verify(token: string): AccessTokenClaims | null {
    const parts = token.split('.');
    if (parts.length !== 3) {
      return null;
    }
    const [header, body, signature] = parts;
    const expected = this.sign(`${header}.${body}`);
    const given = Buffer.from(signature, 'base64url');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      return null;
    }
    let payload: TokenPayload;
    try {
      payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as TokenPayload;
    } catch {
      return null;
    }
    if (typeof payload?.userId !== 'string' || typeof payload?.region !== 'string' || payload.region.length === 0) {
      return null;
    }
    if (!isActorRole(payload.role)) {
      return null;
    }
    if (typeof payload.exp !== 'number' || payload.exp < Date.now() / 1000) {
      return null;
    }
    return { userId: payload.userId, role: payload.role, region: payload.region };
  }

  private sign(data: string): Buffer {
    return createHmac('sha256', this.secret).update(data).digest();
  }
}
