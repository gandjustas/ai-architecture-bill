import type { Request, RequestHandler } from 'express';
import jwt from 'jsonwebtoken';
import { config } from './config';
import { pool } from './db';
import { HttpError } from './errors';
import { can, Permission, Role, ROLES } from './permissions';

export type { Role };

export interface AuthUser {
  id: number;
  role: Role;
  /** Регион пользователя (нормализованный) или null. Для менеджера/поддержки/администратора ограничивает доступ. */
  region: string | null;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export function signToken(user: Pick<AuthUser, 'id' | 'role'>): string {
  return jwt.sign({ role: user.role }, config.jwtSecret, {
    subject: String(user.id),
    expiresIn: config.jwtExpiresIn as jwt.SignOptions['expiresIn'],
  });
}

function readToken(req: Request): Pick<AuthUser, 'id' | 'role'> | null {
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
    if (!Number.isInteger(id) || !ROLES.includes(payload.role)) {
      throw new Error('bad claims');
    }
    return { id, role: payload.role as Role };
  } catch {
    throw new HttpError(401, 'unauthorized', 'Недействительный или просроченный токен');
  }
}

/**
 * Разбирает токен и берёт АКТУАЛЬНЫЕ роль и регион из БД, а не из токена: смена роли или региона,
 * удаление пользователя вступают в силу сразу, а не после истечения токена.
 */
async function resolveUser(req: Request): Promise<AuthUser | null> {
  const claims = readToken(req);
  if (!claims) return null;
  const { rows } = await pool.query('SELECT id, role, region FROM users WHERE id = $1', [claims.id]);
  if (!rows[0]) throw new HttpError(401, 'unauthorized', 'Пользователь не найден');
  return { id: rows[0].id, role: rows[0].role as Role, region: rows[0].region ?? null };
}

/** Требует валидный токен. */
export const authenticate: RequestHandler = (req, _res, next) => {
  resolveUser(req)
    .then((user) => {
      if (!user) throw new HttpError(401, 'unauthorized', 'Требуется авторизация');
      req.user = user;
      next();
    })
    .catch(next);
};

/** Токен необязателен, но если он передан, то должен быть валидным. */
export const optionalAuth: RequestHandler = (req, _res, next) => {
  resolveUser(req)
    .then((user) => {
      if (user) req.user = user;
      next();
    })
    .catch(next);
};

export function requireRole(role: Role): RequestHandler {
  return (req, _res, next) => {
    if (!req.user) return next(new HttpError(401, 'unauthorized', 'Требуется авторизация'));
    if (req.user.role !== role) return next(new HttpError(403, 'forbidden', 'Недостаточно прав'));
    next();
  };
}

/** Требует, чтобы у роли пользователя было хотя бы одно из перечисленных прав. */
export function requirePermission(...permissions: Permission[]): RequestHandler {
  return (req, _res, next) => {
    if (!req.user) return next(new HttpError(401, 'unauthorized', 'Требуется авторизация'));
    const role = req.user.role;
    if (!permissions.some((p) => can(role, p))) {
      return next(new HttpError(403, 'forbidden', 'Недостаточно прав для этого действия'));
    }
    next();
  };
}

export function currentUser(req: Request): AuthUser {
  if (!req.user) throw new HttpError(401, 'unauthorized', 'Требуется авторизация');
  return req.user;
}
