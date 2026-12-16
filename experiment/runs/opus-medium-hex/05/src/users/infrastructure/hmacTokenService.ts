import { createHmac, timingSafeEqual } from 'node:crypto';
import { Actor, isRole } from '../../shared/domain/actor';
import { Clock } from '../../shared/application/ports';
import { TokenService } from '../application/ports';

interface TokenPayload {
  sub: string;
  role: string;
  exp: number;
}

/** Подписанный HMAC-SHA256 токен вида `<payload>.<signature>` (base64url). */
export class HmacTokenService implements TokenService {
  constructor(
    private readonly secret: string,
    private readonly ttlSeconds: number,
    private readonly clock: Clock,
  ) {
    if (secret.length < 16) {
      throw new Error('AUTH_SECRET должен быть не короче 16 символов');
    }
  }

  issue(actor: Actor): string {
    const payload: TokenPayload = {
      sub: actor.userId,
      role: actor.role,
      exp: Math.floor(this.clock.now().getTime() / 1000) + this.ttlSeconds,
    };
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return `${body}.${this.sign(body)}`;
  }

  verify(token: string): Actor | null {
    const [body, signature] = token.split('.');
    if (!body || !signature) {
      return null;
    }
    const expected = Buffer.from(this.sign(body));
    const actual = Buffer.from(signature);
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      return null;
    }
    let payload: Partial<TokenPayload>;
    try {
      payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Partial<TokenPayload>;
    } catch {
      return null;
    }
    const nowSeconds = Math.floor(this.clock.now().getTime() / 1000);
    if (typeof payload.sub !== 'string' || !isRole(payload.role) || typeof payload.exp !== 'number' || payload.exp < nowSeconds) {
      return null;
    }
    return { userId: payload.sub, role: payload.role };
  }

  private sign(body: string): string {
    return createHmac('sha256', this.secret).update(body).digest('base64url');
  }
}
