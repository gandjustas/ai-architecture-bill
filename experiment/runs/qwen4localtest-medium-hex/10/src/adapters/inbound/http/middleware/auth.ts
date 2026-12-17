import { Request, Response, NextFunction } from 'express';
import { Actor } from '../../../../domain/shared/actor';
import { TokenService } from '../../../../domain/users/ports';
import { UnauthorizedError, ForbiddenError } from '../../../../domain/shared/errors';

declare module 'express-serve-static-core' {
  interface Request {
    actor?: Actor;
  }
}

/** Validates the Bearer token and attaches the actor to the request. */
export function createAuthMiddleware(tokenService: TokenService) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      next(new UnauthorizedError('Authorization header with Bearer token is required'));
      return;
    }
    try {
      const payload = tokenService.verify(header.slice('Bearer '.length));
      req.actor = { id: payload.sub, role: payload.role, region: payload.region };
      next();
    } catch (error) {
      next(error);
    }
  };
}

/** Must be used after createAuthMiddleware. */
export function requireAdmin(req: Request, _res: Response, next: NextFunction): void {
  if (req.actor?.role !== 'admin') {
    next(new ForbiddenError('Administrator privileges are required'));
    return;
  }
  next();
}