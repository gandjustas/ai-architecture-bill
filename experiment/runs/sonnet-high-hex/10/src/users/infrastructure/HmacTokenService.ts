import { createHmac, timingSafeEqual } from 'node:crypto';
import { Clock } from '../../shared/kernel/ports';
import { ROLES, Role } from '../../shared/kernel/principal';
import { TokenService, TokenSubject } from '../application/ports';

interface Claims {
  sub: string;
  role: Role;
  exp: number;
}

/** Подписанный токен формата <payload>.<signature> (HMAC-SHA256, base64url). Без внешних библиотек. */
export class HmacTokenService implements TokenService {
  constructor(
    private readonly secret: string,
    private readonly ttlSeconds: number,
    private readonly clock: Clock,
  ) {}

  issue(subject: TokenSubject): string {
    const claims: Claims = {
      sub: subject.userId,
      role: subject.role,
      exp: Math.floor(this.clock.now().getTime() / 1000) + this.ttlSeconds,
    };
    const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
    return `${body}.${this.sign(body)}`;
  }

  verify(token: string): TokenSubject | null {
    const [body, signature, extra] = token.split('.');
    if (!body || !signature || extra !== undefined) return null;

    const expected = Buffer.from(this.sign(body));
    const actual = Buffer.from(signature);
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;

    try {
      const claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Claims;
      if (typeof claims.sub !== 'string' || !ROLES.includes(claims.role)) return null;
      if (typeof claims.exp !== 'number' || claims.exp <= Math.floor(this.clock.now().getTime() / 1000)) return null;
      return { userId: claims.sub, role: claims.role };
    } catch {
      return null;
    }
  }

  private sign(body: string): string {
    return createHmac('sha256', this.secret).update(body).digest('base64url');
  }
}
