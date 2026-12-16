import { createHmac, timingSafeEqual } from 'node:crypto';
import { ROLES, type Actor, type Role } from '../../shared/domain/Actor';
import type { TokenService } from '../application/ports';

interface Claims {
  sub: string;
  role: Role;
  exp: number;
}

/** Компактный подписанный токен в стиле JWT (HS256). */
export class HmacTokenService implements TokenService {
  constructor(
    private readonly secret: string,
    private readonly ttlSeconds = 60 * 60 * 12,
    private readonly nowSeconds: () => number = () => Math.floor(Date.now() / 1000),
  ) {
    if (!secret) throw new Error('Token secret must not be empty');
  }

  issue(actor: Actor): string {
    const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
    const claims: Claims = { sub: actor.userId, role: actor.role, exp: this.nowSeconds() + this.ttlSeconds };
    const payload = b64url(JSON.stringify(claims));
    return `${header}.${payload}.${this.sign(`${header}.${payload}`)}`;
  }

  verify(token: string): Actor | null {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [header, payload, signature] = parts as [string, string, string];
    const expected = Buffer.from(this.sign(`${header}.${payload}`));
    const actual = Buffer.from(signature);
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
    try {
      const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Partial<Claims>;
      if (typeof claims.sub !== 'string' || typeof claims.exp !== 'number') return null;
      if (!claims.role || !ROLES.includes(claims.role)) return null;
      if (claims.exp <= this.nowSeconds()) return null;
      return { userId: claims.sub, role: claims.role };
    } catch {
      return null;
    }
  }

  private sign(data: string): string {
    return createHmac('sha256', this.secret).update(data).digest('base64url');
  }
}

function b64url(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64url');
}
