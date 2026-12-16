import { NextFunction, Request, Response } from 'express';
import jwt, { SignOptions } from 'jsonwebtoken';
import { config } from './config';
import { forbidden, unauthorized } from './errors';

export type Role = 'customer' | 'admin';

export interface AuthUser {
  id: number;
  email: string;
  role: Role;
}

export interface AuthedRequest extends Request {
  user: AuthUser;
}

interface TokenPayload {
  sub: string;
  email: string;
  role: Role;
}

export function signToken(user: AuthUser): string {
  const payload: TokenPayload = { sub: String(user.id), email: user.email, role: user.role };
  return jwt.sign(payload, config.jwtSecret, {
    expiresIn: config.jwtExpiresIn as SignOptions['expiresIn'],
    algorithm: 'HS256',
  });
}

export function requireAuth(req: Request, _res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return next(unauthorized());
  }
  try {
    const decoded = jwt.verify(header.slice(7), config.jwtSecret, {
      algorithms: ['HS256'],
    }) as TokenPayload;
    (req as AuthedRequest).user = { id: Number(decoded.sub), email: decoded.email, role: decoded.role };
    next();
  } catch {
    next(unauthorized('Invalid or expired token'));
  }
}

export function requireRole(role: Role) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const user = (req as AuthedRequest).user;
    if (!user) return next(unauthorized());
    if (user.role !== role) return next(forbidden());
    next();
  };
}
