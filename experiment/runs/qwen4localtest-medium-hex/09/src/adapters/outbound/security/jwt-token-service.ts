import jwt from 'jsonwebtoken';
import { TokenPayload, TokenService } from '../../../domain/users/ports';
import { DEFAULT_REGION, isRole } from '../../../domain/shared/actor';
import { UnauthorizedError } from '../../../domain/shared/errors';

export class JwtTokenService implements TokenService {
  constructor(private readonly secret: string) {}

  issue(payload: TokenPayload): string {
    return jwt.sign(
      { sub: payload.sub, role: payload.role, region: payload.region },
      this.secret,
      { expiresIn: '8h' },
    );
  }

  verify(token: string): TokenPayload {
    try {
      const decoded = jwt.verify(token, this.secret) as jwt.JwtPayload;
      if (typeof decoded.sub !== 'string' || !isRole(decoded.role)) {
        throw new Error('Invalid payload');
      }
      return {
        sub: decoded.sub,
        role: decoded.role,
        region: typeof decoded.region === 'string' ? decoded.region : DEFAULT_REGION,
      };
    } catch {
      throw new UnauthorizedError('Invalid or expired token');
    }
  }
}