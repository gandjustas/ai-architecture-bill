import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { Pool } from 'pg';
import jwt from 'jsonwebtoken';
import { forbidden, unauthorized } from './errors.js';

export type Role = 'customer' | 'manager' | 'support' | 'admin';
export const ROLES: readonly Role[] = ['customer', 'manager', 'support', 'admin'];
export interface AuthUser {
  id: number;
  role: Role;
  /** Canonical (lower-case) region of the user; null if none is assigned. */
  region: string | null;
}

declare module 'express-serve-static-core' {
  interface Request {
    user?: AuthUser;
  }
}

function scryptAsync(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scrypt(password, salt, 64, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, saltHex, keyHex] = stored.split('$');
  if (scheme !== 'scrypt' || !saltHex || !keyHex) return false;
  const expected = Buffer.from(keyHex, 'hex');
  const actual = await scryptAsync(password, Buffer.from(saltHex, 'hex'));
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export interface TokenService {
  sign(user: { id: number; role: Role }): string;
  verify(token: string): { id: number; role: Role } | null;
}

export function createTokenService(secret?: string): TokenService {
  let key = secret ?? process.env.JWT_SECRET;
  if (!key) {
    key = randomBytes(32).toString('hex');
    console.warn('JWT_SECRET is not set: using a random secret, tokens die on restart');
  }
  const k = key;
  return {
    sign: (user) =>
      jwt.sign({ role: user.role }, k, { subject: String(user.id), expiresIn: '12h' }),
    verify(token) {
      try {
        const p = jwt.verify(token, k, { algorithms: ['HS256'] });
        if (typeof p === 'string' || !p.sub) return null;
        const id = Number(p.sub);
        if (!Number.isInteger(id) || typeof p.role !== 'string' || !ROLES.includes(p.role as Role)) return null;
        return { id, role: p.role as Role };
      } catch {
        return null;
      }
    },
  };
}

/**
 * Verifies the token, then takes the user's CURRENT role and region from the database, so a role change
 * (promotion, demotion) or a deleted account takes effect immediately, not when the token expires.
 */
export function authenticate(tokens: TokenService, pool: Pool) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const header = req.headers.authorization;
      const m = header ? /^Bearer\s+(.+)$/i.exec(header) : null;
      const claims = m ? tokens.verify(m[1]!) : null;
      if (!claims) return next(unauthorized('Missing or invalid token'));
      const { rows } = await pool.query<{ role: Role; region: string | null }>(
        'SELECT role, region FROM users WHERE id = $1',
        [claims.id],
      );
      if (!rows[0]) return next(unauthorized('Missing or invalid token'));
      req.user = { id: claims.id, role: rows[0].role, region: rows[0].region };
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function requireRole(...roles: Role[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return next(forbidden('Insufficient permissions'));
    }
    next();
  };
}
