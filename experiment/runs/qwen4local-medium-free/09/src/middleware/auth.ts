import { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../config';
import { pool } from '../db';
import { HttpError } from '../utils/http';

export type Role = 'buyer' | 'manager' | 'support' | 'admin';

export interface AuthUser {
  id: number;
  email: string;
  name: string;
  role: Role;
  region: string | null;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export function signToken(user: AuthUser): string {
  return jwt.sign({ sub: user.id }, config.jwtSecret, {
    expiresIn: config.jwtExpiresIn,
  });
}

/**
 * Verifies the JWT and loads the user from the database, so role and region
 * changes (assigned by an administrator) take effect immediately.
 */
export async function authenticate(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return next(new HttpError(401, 'Authorization token is required'));
  }

  let payload: { sub: number };
  try {
    payload = jwt.verify(header.slice(7), config.jwtSecret) as { sub: number };
  } catch {
    return next(new HttpError(401, 'Invalid or expired token'));
  }

  try {
    const result = await pool.query(
      'SELECT id, email, name, role, region FROM users WHERE id = $1',
      [payload.sub],
    );
    const row = result.rows[0];
    if (!row) {
      return next(new HttpError(401, 'User no longer exists'));
    }
    req.user = {
      id: Number(row.id),
      email: row.email,
      name: row.name,
      role: row.role,
      region: row.region,
    };
    next();
  } catch (err) {
    next(err);
  }
}

export function requireAuth(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) return next(new HttpError(401, 'Authentication required'));
  next();
}

export function requireAdmin(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) return next(new HttpError(401, 'Authentication required'));
  if (req.user.role !== 'admin') {
    return next(new HttpError(403, 'Administrator privileges required'));
  }
  next();
}

/** Allows only the listed roles. */
export function requireRole(...roles: Role[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) return next(new HttpError(401, 'Authentication required'));
    if (!roles.includes(req.user.role)) {
      return next(new HttpError(403, 'Insufficient privileges'));
    }
    next();
  };
}