import { RequestHandler } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../config';
import { ApiError } from '../errors';
import { AuthUser, Role } from '../types';

export const authenticate: RequestHandler = (req, _res, next) => {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    next(new ApiError(401, 'Требуется авторизация'));
    return;
  }
  try {
    const payload = jwt.verify(header.slice(7), config.jwtSecret) as {
      sub: string;
      role: Role;
      region?: string | null;
    };
    req.user = {
      id: Number(payload.sub),
      role: payload.role,
      region: payload.region ?? null,
    };
    next();
  } catch {
    next(new ApiError(401, 'Недействительный токен'));
  }
};

export function requireRole(...roles: Role[]): RequestHandler {
  return (req, _res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      next(new ApiError(403, 'Недостаточно прав'));
      return;
    }
    next();
  };
}

export function currentUser(req: { user?: AuthUser }): AuthUser {
  if (!req.user) {
    throw new ApiError(401, 'Требуется авторизация');
  }
  return req.user;
}

export function signToken(user: AuthUser): string {
  return jwt.sign({ role: user.role, region: user.region }, config.jwtSecret, {
    subject: String(user.id),
    expiresIn: config.jwtExpiresIn,
  });
}
