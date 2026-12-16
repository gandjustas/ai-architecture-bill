import { Actor } from '../../domain/actor';
import { UnauthorizedError } from '../../domain/errors';

declare global {
  namespace Express {
    interface Request {
      auth?: Actor;
    }
  }
}

export function currentAuth(req: { auth?: Actor }): Actor {
  if (!req.auth) {
    throw new UnauthorizedError('Not authenticated');
  }
  return req.auth;
}
