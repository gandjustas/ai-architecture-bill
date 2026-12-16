import type { NextFunction, Request, Response } from 'express';
import { UnauthorizedError, ForbiddenError, DomainError } from '../../shared/errors.js';
import type { TokenService } from '../../contexts/users/ports/tokenService.js';
import type { UserRole } from '../../contexts/users/domain/user.js';

/** Authenticated principal attached to the request. */
export interface AuthenticatedUser {
  id: string;
  email: string;
  role: UserRole;
  /** Business region the user operates in (null when unset). */
  region: string | null;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
    }
  }
}

export function requireAuth(tokens: TokenService) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      next(new UnauthorizedError('authorization header is required'));
      return;
    }
    const token = header.slice('Bearer '.length).trim();
    const payload = tokens.verify(token);
    if (!payload) {
      next(new UnauthorizedError('invalid or expired token'));
      return;
    }
    req.user = { id: payload.userId, email: payload.email, role: payload.role, region: payload.region ?? null };
    next();
  };
}

export function requireAdmin(req: Request, _res: Response, next: NextFunction): void {
  if (!req.user) {
    next(new UnauthorizedError());
    return;
  }
  if (req.user.role !== 'admin') {
    next(new ForbiddenError('admin access required'));
    return;
  }
  next();
}

/** Central error translation. Domain errors carry their own status code;
 *  anything else becomes a 500. */
export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (err instanceof DomainError) {
    res.status(err.statusCode).json({ error: { code: err.code, message: err.message } });
    return;
  }
  if (err instanceof SyntaxError) {
    // Express JSON body parse failure.
    res.status(400).json({ error: { code: 'bad_request', message: 'malformed JSON body' } });
    return;
  }
  console.error('unexpected error', err);
  res.status(500).json({ error: { code: 'internal_error', message: 'internal server error' } });
}
