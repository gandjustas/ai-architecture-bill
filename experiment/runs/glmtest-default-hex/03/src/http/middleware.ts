import { NextFunction, Request, Response } from 'express';
import { Authenticate } from '../contexts/users/application/authenticate';
import { Actor } from '../contexts/users/domain/user';
import { ForbiddenError, UnauthorizedError } from '../shared/errors';

export type AsyncRequestHandler = (
  req: Request,
  res: Response,
  next: NextFunction,
) => Promise<unknown>;

export function asyncHandler(handler: AsyncRequestHandler) {
  return (req: Request, res: Response, next: NextFunction): void => {
    handler(req, res, next).catch(next);
  };
}

/** Resolves the Authorization bearer token into an authenticated actor. */
export function requireAuth(authenticate: Authenticate) {
  return asyncHandler(async (req: Request, _res: Response, next: NextFunction) => {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      throw new UnauthorizedError('missing bearer token');
    }
    const actor: Actor = await authenticate.execute(header.slice('Bearer '.length).trim());
    req.actor = actor;
    next();
  });
}

/** Must run after requireAuth. */
export function requireAdmin(req: Request, _res: Response, next: NextFunction): void {
  if (!req.actor) {
    throw new UnauthorizedError('missing bearer token');
  }
  if (req.actor.role !== 'admin') {
    throw new ForbiddenError('admin privileges required');
  }
  next();
}
