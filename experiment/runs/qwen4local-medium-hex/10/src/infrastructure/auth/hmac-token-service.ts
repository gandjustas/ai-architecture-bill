import { createHmac, timingSafeEqual } from 'crypto';
import { TokenService, TokenPayload } from '../../contexts/users/application/ports';
import { Role, ROLES } from '../../contexts/users/domain/user';
import { normalizeRegion } from '../../shared/region';
import { UnauthorizedError } from '../../shared/errors';

interface SignedPayload extends TokenPayload {
  exp: number; // unix seconds
}

/**
 * Infrastructure: токены доступа подписываются HMAC-SHA256 (Node crypto).
 * Формат: base64url(JSON payload) + "." + base64url(signature).
 */
export class HmacTokenService implements TokenService {
  constructor(private readonly secret: string) {
    if (!secret || secret.length < 16) {
      throw new Error('TOKEN_SECRET должен быть задан и содержать не менее 16 символов');
    }
  }

  sign(payload: TokenPayload, ttlSeconds = 3600): string {
    const signed: SignedPayload = {
      ...payload,
      exp: Math.floor(Date.now() / 1000) + ttlSeconds,
    };
    const data = Buffer.from(JSON.stringify(signed)).toString('base64url');
    const signature = this.signData(data);
    return `${data}.${signature}`;
  }

  verify(token: string): TokenPayload {
    const parts = String(token ?? '').split('.');
    if (parts.length !== 2) throw new UnauthorizedError('Некорректный токен');

    const [data, signature] = parts;
    const expected = this.signData(data);
    const provided = Buffer.from(signature, 'base64url');
    const expectedBuf = Buffer.from(expected, 'base64url');
    if (provided.length !== expectedBuf.length || !timingSafeEqual(provided, expectedBuf)) {
      throw new UnauthorizedError('Некорректная подпись токена');
    }

    let signed: SignedPayload;
    try {
      signed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    } catch {
      throw new UnauthorizedError('Некорректный токен');
    }

    if (typeof signed.exp !== 'number' || signed.exp < Math.floor(Date.now() / 1000)) {
      throw new UnauthorizedError('Срок действия токена истёк');
    }
    if (!signed.userId || !ROLES.includes(signed.role)) {
      throw new UnauthorizedError('Некорректные данные токена');
    }
    const region = normalizeRegion(signed.region);
    if (!region) {
      throw new UnauthorizedError('Некорректные данные токена');
    }
    return { userId: signed.userId, role: signed.role as Role, region };
  }

  private signData(data: string): string {
    return createHmac('sha256', this.secret).update(data).digest('base64url');
  }
}
