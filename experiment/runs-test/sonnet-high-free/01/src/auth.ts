import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { forbidden, unauthorized } from './errors.js';

export type Role = 'customer' | 'admin';
export interface AuthUser {
  id: number;
  role: Role;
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
  sign(user: AuthUser): string;
  verify(token: string): AuthUser | null;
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
        if (!Number.isInteger(id) || (p.role !== 'customer' && p.role !== 'admin')) return null;
        return { id, role: p.role };
      } catch {
        return null;
      }
    },
  };
}

export function authenticate(tokens: TokenService) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const header = req.headers.authorization;
    const m = header ? /^Bearer\s+(.+)$/i.exec(header) : null;
    const user = m ? tokens.verify(m[1]!) : null;
    if (!user) return next(unauthorized('Missing or invalid token'));
    req.user = user;
    next();
  };
}

export function requireRole(role: Role) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (req.user?.role !== role) return next(forbidden('Insufficient permissions'));
    next();
  };
}
