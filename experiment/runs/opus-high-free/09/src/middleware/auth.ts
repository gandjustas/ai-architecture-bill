import { NextFunction, Request, RequestHandler, Response } from 'express';
import { AuthUser, verifyToken } from '../auth';
import { hasPermission, Permission } from '../permissions';
import { pool } from '../db';
import { forbidden, unauthorized } from '../errors';
import { asyncHandler } from '../http';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

async function loadUser(header: string): Promise<AuthUser> {
  if (!header.startsWith('Bearer ')) {
    throw unauthorized('Expected "Authorization: Bearer <token>"');
  }
  let userId: number;
  try {
    userId = verifyToken(header.slice('Bearer '.length).trim());
  } catch {
    throw unauthorized('Invalid or expired token');
  }
  // Load the user on every request so role/region changes and deletions take effect immediately.
  const { rows } = await pool.query<AuthUser>(
    'SELECT id, email, role, region FROM users WHERE id = $1',
    [userId],
  );
  if (!rows[0]) {
    throw unauthorized('Invalid or expired token');
  }
  return rows[0];
}

export const authenticate: RequestHandler = asyncHandler(async (req, _res, next) => {
  const header = req.header('authorization');
  if (!header) throw unauthorized();
  req.user = await loadUser(header);
  next();
});

/** Attaches the user if a token is present, but lets anonymous requests through. */
export const optionalAuthenticate: RequestHandler = asyncHandler(async (req, _res, next) => {
  const header = req.header('authorization');
  if (header) req.user = await loadUser(header);
  next();
});

/** Route guard: the user must hold every listed permission. */
export function requirePermission(...permissions: Permission[]): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) return next(unauthorized());
    if (!permissions.every((p) => hasPermission(req.user, p))) return next(forbidden());
    next();
  };
}

/** Route guard: the user must hold at least one of the listed permissions. */
export function requireAnyPermission(...permissions: Permission[]): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) return next(unauthorized());
    if (!permissions.some((p) => hasPermission(req.user, p))) return next(forbidden());
    next();
  };
}

export function currentUser(req: Request): AuthUser {
  if (!req.user) throw unauthorized();
  return req.user;
}
