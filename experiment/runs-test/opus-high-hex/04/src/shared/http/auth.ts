import type { Request, RequestHandler, Response } from 'express';
import type { Actor, Role } from '../domain/Actor';
import { ForbiddenError, UnauthorizedError } from '../domain/errors';

/** Входной порт аутентификации: HTTP-слою всё равно, как устроены пользователи. */
export type Authenticate = (token: string) => Promise<Actor>;

export function authMiddleware(authenticate: Authenticate): RequestHandler {
  return async (req, res, next) => {
    const header = req.header('authorization') ?? '';
    const [scheme, token] = header.split(' ');
    if (scheme?.toLowerCase() !== 'bearer' || !token) {
      throw new UnauthorizedError('unauthorized', 'Missing bearer token');
    }
    res.locals.actor = await authenticate(token);
    next();
  };
}

export function requireRole(role: Role): RequestHandler {
  return (_req, res, next) => {
    const actor = res.locals.actor as Actor | undefined;
    if (!actor) throw new UnauthorizedError('unauthorized', 'Authentication required');
    if (actor.role !== role) throw new ForbiddenError('forbidden', `Role "${role}" required`);
    next();
  };
}

export function currentActor(res: Response): Actor {
  const actor = res.locals.actor as Actor | undefined;
  if (!actor) throw new UnauthorizedError('unauthorized', 'Authentication required');
  return actor;
}

export function param(req: Request, name: string): string {
  const value = req.params[name];
  return typeof value === 'string' ? value : '';
}
