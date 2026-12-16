import { createHmac, timingSafeEqual } from 'node:crypto';
import { Role, ROLES } from '../../../shared/domain/actor';
import { UnauthorizedError } from '../../../shared/domain/errors';
import { AuthContext, TokenService } from '../application/ports/token-service';

interface TokenPayload extends AuthContext {
  exp: number;
}

export class HmacTokenService implements TokenService {
  constructor(
    private readonly secret: string,
    private readonly ttlSeconds: number
  ) {}

  issue(context: AuthContext): string {
    const payload: TokenPayload = {
      ...context,
      exp: Math.floor(Date.now() / 1000) + this.ttlSeconds,
    };
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return `${body}.${this.sign(body)}`;
  }

  verify(token: string): AuthContext {
    const [body, signature] = token.split('.');
    if (!body || !signature) {
      throw new UnauthorizedError('Invalid token');
    }
    const expected = Buffer.from(this.sign(body));
    const actual = Buffer.from(signature);
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      throw new UnauthorizedError('Invalid token');
    }
    let payload: TokenPayload;
    try {
      payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    } catch {
      throw new UnauthorizedError('Invalid token');
    }
    if (
      typeof payload.userId !== 'string' ||
      !ROLES.includes(payload.role as Role) ||
      typeof payload.region !== 'string' ||
      payload.region === '' ||
      typeof payload.exp !== 'number' ||
      payload.exp < Math.floor(Date.now() / 1000)
    ) {
      throw new UnauthorizedError('Token expired or malformed');
    }
    return { userId: payload.userId, role: payload.role, region: payload.region };
  }

  private sign(body: string): string {
    return createHmac('sha256', this.secret).update(body).digest('base64url');
  }
}
