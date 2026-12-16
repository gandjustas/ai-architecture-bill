import { NextFunction, Request, RequestHandler, Response } from 'express';
import { Actor } from '../../domain/actor';
import { ForbiddenError, UnauthorizedError } from '../../domain/errors';
import { TokenService } from '../../application/ports/token-service';

declare module 'express-serve-static-core' {
  interface Request {
    actor?: Actor;
  }
}

/**
 * Adapter: Express middleware that authenticates the caller and stores
 * the Actor in req.actor. Controllers never touch tokens or the database.
 */
export function requireAuth(tokenService: TokenService): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      next(new UnauthorizedError('Missing bearer token'));
      return;
    }
    const claims = tokenService.verify(header.slice('Bearer '.length).trim());
    if (!claims) {
      next(new UnauthorizedError('Invalid or expired token'));
      return;
    }
    req.actor = { userId: claims.userId, role: claims.role, region: claims.region };
    next();
  };
}

export function requireAdmin(req: Request, _res: Response, next: NextFunction): void {
  if (!req.actor || req.actor.role !== 'admin') {
    next(new ForbiddenError('Administrator role required'));
    return;
  }
  next();
}

export function currentActor(req: Request): Actor {
  if (!req.actor) {
    throw new UnauthorizedError('Authentication required');
  }
  return req.actor;
}
