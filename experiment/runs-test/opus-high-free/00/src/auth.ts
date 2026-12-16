import type { RequestHandler } from 'express';
import jwt from 'jsonwebtoken';
import type { Pool } from 'pg';
import { forbidden, unauthorized } from './errors';

export type Role = 'customer' | 'admin';

export interface AuthUser {
  id: number;
  email: string;
  role: Role;
}

declare module 'express-serve-static-core' {
  interface Request {
    user?: AuthUser;
  }
}

export interface TokenService {
  sign(user: AuthUser): string;
  /** Returns the user id from a valid token, throws otherwise. */
  verify(token: string): number;
}

export function createTokenService(secret: string, expiresIn: string): TokenService {
  return {
    sign(user) {
      return jwt.sign({ role: user.role }, secret, {
        subject: String(user.id),
        expiresIn: expiresIn as jwt.SignOptions['expiresIn'],
        algorithm: 'HS256',
      });
    },
    verify(token) {
      const payload = jwt.verify(token, secret, { algorithms: ['HS256'] });
      if (typeof payload === 'string' || !payload.sub || !/^\d+$/.test(payload.sub)) {
        throw new Error('Malformed token');
      }
      return Number(payload.sub);
    },
  };
}

/**
 * Authenticates the bearer token. The user (and role) is re-read from the database so
 * that role changes take effect immediately and deleted users lose access.
 */
export function requireAuth(tokens: TokenService, pool: Pool): RequestHandler {
  return async (req, _res, next) => {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      throw unauthorized();
    }
    let userId: number;
    try {
      userId = tokens.verify(header.slice('Bearer '.length).trim());
    } catch {
      throw unauthorized('Invalid or expired token');
    }
    const { rows } = await pool.query<AuthUser>('SELECT id, email, role FROM users WHERE id = $1', [userId]);
    if (rows.length === 0) {
      throw unauthorized('User no longer exists');
    }
    req.user = rows[0];
    next();
  };
}

export const requireAdmin: RequestHandler = (req, _res, next) => {
  if (req.user?.role !== 'admin') {
    throw forbidden('Administrator role required');
  }
  next();
};

export function currentUser(req: { user?: AuthUser }): AuthUser {
  if (!req.user) throw unauthorized();
  return req.user;
}
