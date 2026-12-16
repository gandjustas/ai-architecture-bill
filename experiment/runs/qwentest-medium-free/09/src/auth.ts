import { createHmac, timingSafeEqual } from 'node:crypto';
import bcrypt from 'bcryptjs';
import type { RequestHandler } from 'express';
import { pool } from './db';
import { HttpError } from './errors';

export type Role = 'buyer' | 'manager' | 'support' | 'admin';

export const ROLES: readonly Role[] = ['buyer', 'manager', 'support', 'admin'];

export interface AuthUser {
  id: number;
  email: string;
  role: Role;
  region: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

const SECRET = process.env.AUTH_SECRET ?? 'dev-secret-change-me';

export function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 10);
}

export function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

function sign(payload: string): string {
  return createHmac('sha256', SECRET).update(payload).digest('hex');
}

export function issueToken(userId: number): string {
  const payload = String(userId);
  return `${payload}.${sign(payload)}`;
}

function parseToken(token: string): number | null {
  const dot = token.indexOf('.');
  if (dot <= 0) return null;
  const payload = token.slice(0, dot);
  const signature = token.slice(dot + 1);
  const expected = sign(payload);
  if (
    signature.length !== expected.length ||
    !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))
  ) {
    return null;
  }
  const id = Number(payload);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export const requireAuth: RequestHandler = async (req, _res, next) => {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    throw new HttpError(401, 'authentication required');
  }
  const userId = parseToken(header.slice(7));
  if (userId === null) {
    throw new HttpError(401, 'invalid token');
  }
  const { rows } = await pool.query<AuthUser>(
    'SELECT id, email, role, region FROM users WHERE id = $1',
    [userId]
  );
  if (rows.length === 0) {
    throw new HttpError(401, 'invalid token');
  }
  req.user = rows[0];
  next();
};

export const requireAdmin: RequestHandler = (req, _res, next) => {
  if (req.user?.role !== 'admin') {
    throw new HttpError(403, 'admin access required');
  }
  next();
};

export function requireRole(...roles: Role[]): RequestHandler {
  return (req, _res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      throw new HttpError(403, 'insufficient permissions');
    }
    next();
  };
}

export function currentUser(req: { user?: AuthUser }): AuthUser {
  if (!req.user) throw new HttpError(401, 'authentication required');
  return req.user;
}