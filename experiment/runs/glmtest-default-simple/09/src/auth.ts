import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';

const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret';

export interface User {
  id: number;
  email?: string;
  role: string;
  region?: string | null;
}

declare global {
  namespace Express {
    interface Request {
      user?: User;
    }
  }
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function checkPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(':');
  const candidate = crypto.scryptSync(password, salt, 64);
  return crypto.timingSafeEqual(candidate, Buffer.from(hash, 'hex'));
}

export function makeToken(user: User): string {
  return jwt.sign({ id: user.id, role: user.role, region: user.region ?? null }, JWT_SECRET, { expiresIn: 7 * 24 * 3600 });
}

export function getUser(req: Request): User | null {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) return null;
  try {
    const payload = jwt.verify(header.slice(7), JWT_SECRET);
    if (typeof payload === 'string') return null;
    return { id: payload.id, role: payload.role, region: payload.region };
  } catch {
    return null;
  }
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const user = getUser(req);
  if (!user) {
    res.status(401).json({ error: 'authorization required' });
    return;
  }
  req.user = user;
  next();
}

export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  const user = getUser(req);
  if (!user) {
    res.status(401).json({ error: 'authorization required' });
    return;
  }
  if (user.role !== 'admin') {
    res.status(403).json({ error: 'admin only' });
    return;
  }
  req.user = user;
  next();
}
