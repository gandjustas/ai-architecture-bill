import type { Request, RequestHandler } from 'express';
import jwt from 'jsonwebtoken';
import { config } from './config';
import { HttpError } from './errors';

export type Role = 'customer' | 'admin';

export interface AuthUser {
  id: number;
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

export function signToken(user: AuthUser): string {
  return jwt.sign({ role: user.role }, config.jwtSecret, {
    subject: String(user.id),
    expiresIn: config.jwtExpiresIn as jwt.SignOptions['expiresIn'],
  });
}

function readToken(req: Request): AuthUser | null {
  const header = req.headers.authorization;
  if (!header) return null;
  const [scheme, token] = header.split(' ');
  if (scheme?.toLowerCase() !== 'bearer' || !token) {
    throw new HttpError(401, 'unauthorized', 'Ожидается заголовок Authorization: Bearer <token>');
  }
  try {
    const payload = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
    if (typeof payload === 'string') throw new Error('bad payload');
    const id = Number(payload.sub);
    if (!Number.isInteger(id) || (payload.role !== 'customer' && payload.role !== 'admin')) {
      throw new Error('bad claims');
    }
    return { id, role: payload.role };
  } catch {
    throw new HttpError(401, 'unauthorized', 'Недействительный или просроченный токен');
  }
}

/** Требует валидный токен. */
export const authenticate: RequestHandler = (req, _res, next) => {
  try {
    const user = readToken(req);
    if (!user) throw new HttpError(401, 'unauthorized', 'Требуется авторизация');
    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
};

/** Токен необязателен, но если он передан, то должен быть валидным. */
export const optionalAuth: RequestHandler = (req, _res, next) => {
  try {
    const user = readToken(req);
    if (user) req.user = user;
    next();
  } catch (err) {
    next(err);
  }
};

export function requireRole(role: Role): RequestHandler {
  return (req, _res, next) => {
    if (!req.user) return next(new HttpError(401, 'unauthorized', 'Требуется авторизация'));
    if (req.user.role !== role) return next(new HttpError(403, 'forbidden', 'Недостаточно прав'));
    next();
  };
}

export function currentUser(req: Request): AuthUser {
  if (!req.user) throw new HttpError(401, 'unauthorized', 'Требуется авторизация');
  return req.user;
}
