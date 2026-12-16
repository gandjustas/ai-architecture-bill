import { NextFunction, Request, RequestHandler, Response } from 'express';
import { AuthUser, Role, verifyToken } from '../auth';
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
  // Load the user on every request so role changes and deletions take effect immediately.
  const { rows } = await pool.query<AuthUser>(
    'SELECT id, email, role FROM users WHERE id = $1',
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

export function requireRole(role: Role): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) return next(unauthorized());
    if (req.user.role !== role) return next(forbidden());
    next();
  };
}

export function currentUser(req: Request): AuthUser {
  if (!req.user) throw unauthorized();
  return req.user;
}
