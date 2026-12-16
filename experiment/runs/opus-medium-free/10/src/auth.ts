import { NextFunction, Request, Response } from 'express';
import jwt, { SignOptions } from 'jsonwebtoken';
import { config } from './config';
import { pool } from './db';
import { forbidden, unauthorized } from './errors';
import { hasPermission, Permission, Role } from './permissions';

export type { Role } from './permissions';

export interface AuthUser {
  id: number;
  email: string;
  role: Role;
  /** Регион сотрудника; для покупателя не используется. */
  region: string | null;
}

export interface AuthedRequest extends Request {
  user: AuthUser;
}

interface TokenPayload {
  sub: string;
}

export function signToken(user: Pick<AuthUser, 'id'>): string {
  const payload: TokenPayload = { sub: String(user.id) };
  return jwt.sign(payload, config.jwtSecret, {
    expiresIn: config.jwtExpiresIn as SignOptions['expiresIn'],
    algorithm: 'HS256',
  });
}

/**
 * Проверяет JWT и загружает пользователя из БД. Роль берётся из БД, а не из токена,
 * поэтому смена роли администратором действует сразу, без перевыпуска токенов.
 */
export function requireAuth(req: Request, _res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return next(unauthorized());
  }
  let userId: number;
  try {
    const decoded = jwt.verify(header.slice(7), config.jwtSecret, { algorithms: ['HS256'] }) as TokenPayload;
    userId = Number(decoded.sub);
  } catch {
    return next(unauthorized('Invalid or expired token'));
  }
  pool
    .query<AuthUser>('SELECT id, email, role, region FROM users WHERE id = $1', [userId])
    .then((result) => {
      const user = result.rows[0];
      if (!user) return next(unauthorized('User no longer exists'));
      (req as AuthedRequest).user = user;
      next();
    })
    .catch(next);
}

export function can(user: AuthUser, permission: Permission): boolean {
  return hasPermission(user.role, permission);
}

/**
 * Разрешение, ограниченное регионом: у пользователя есть permission, у него задан регион
 * и он совпадает с регионом объекта (регионом доставки заказа).
 */
export function canInRegion(user: AuthUser, permission: Permission, region: string | null): boolean {
  return can(user, permission) && user.region !== null && region !== null && user.region === region;
}

export function requirePermission(permission: Permission) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const user = (req as AuthedRequest).user;
    if (!user) return next(unauthorized());
    if (!can(user, permission)) return next(forbidden());
    next();
  };
}
