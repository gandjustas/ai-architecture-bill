import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { unauthorized, forbidden } from '../errors.js';

export interface AuthUser {
  id: number;
  email: string;
  role: 'buyer' | 'admin' | 'manager' | 'support';
  region: string | null;
}

export interface AuthedRequest extends Request {
  user?: AuthUser;
}

export function signToken(user: AuthUser): string {
  return jwt.sign({ sub: user.id, email: user.email, role: user.role, region: user.region ?? null }, config.jwtSecret, {
    expiresIn: config.tokenTtl,
  });
}

export function requireAuth(req: AuthedRequest, _res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return next(unauthorized('Требуется авторизация'));
  }
  try {
    const payload = jwt.verify(header.slice('Bearer '.length), config.jwtSecret) as any;
    req.user = { id: Number(payload.sub), email: payload.email, role: payload.role, region: payload.region ?? null };
    return next();
  } catch {
    return next(unauthorized('Недействительный токен'));
  }
}

export function requireAdmin(req: AuthedRequest, _res: Response, next: NextFunction) {
  if (!req.user) return next(unauthorized());
  if (req.user.role !== 'admin') return next(forbidden('Требуется роль администратора'));
  return next();
}

/** Порождающий роль-проверку middleware (например, requireRoles('manager', 'support')). */
function roleGuard(...roles: Array<NonNullable<AuthUser['role']>>) {
  return (req: AuthedRequest, _res: Response, next: NextFunction) => {
    if (!req.user) return next(unauthorized());
    if (!roles.includes(req.user.role)) return next(forbidden('Недостаточно прав для этого действия'));
    return next();
  };
}

export const requireManager = roleGuard('manager', 'admin');
export const requireSupport = roleGuard('support', 'admin');
export const requireBuyer = roleGuard('buyer');
export const requireAdminOrManagerOrSupport = roleGuard('admin', 'manager', 'support');
