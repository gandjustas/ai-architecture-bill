import { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { forbidden, unauthorized } from './errors';

export type Role = 'customer' | 'admin';

export interface AuthUser {
  id: number;
  email: string;
  role: Role;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export function signToken(user: AuthUser, secret: string): string {
  return jwt.sign({ sub: String(user.id), email: user.email, role: user.role }, secret, { expiresIn: '12h' });
}

export function authenticate(secret: string) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) return next(unauthorized());
    try {
      const payload = jwt.verify(header.slice(7), secret) as jwt.JwtPayload;
      req.user = { id: Number(payload.sub), email: String(payload.email), role: payload.role as Role };
      next();
    } catch {
      next(unauthorized('Invalid or expired token'));
    }
  };
}

export function requireRole(role: Role) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) return next(unauthorized());
    if (req.user.role !== role) return next(forbidden());
    next();
  };
}
