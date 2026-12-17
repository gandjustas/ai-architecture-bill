import { Request, Response, NextFunction } from 'express';
import { TokenService } from '../../../contexts/users/application/ports';
import { Role } from '../../../contexts/users/domain/user';
import { Region } from '../../../shared/region';
import { UnauthorizedError, ForbiddenError } from '../../../shared/errors';

/**
 * Infrastructure/HTTP: аутентификация по Bearer-токену.
 * Контроллеры получают готового req.user и не обращаются к токенам/БД напрямую.
 */

export interface AuthUser {
  id: string;
  role: Role;
  region: Region;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export function createAuthMiddleware(tokens: TokenService) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const header = req.headers.authorization ?? '';
    const [scheme, token] = header.split(' ');
    if (scheme === 'Bearer' && token) {
      try {
        const payload = tokens.verify(token);
        req.user = { id: payload.userId, role: payload.role, region: payload.region };
      } catch (err) {
        // Невалидный токен считаем отсутствием авторизации.
        next();
        return;
      }
    }
    next();
  };
}

/** Требовать аутентификации. */
export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  if (!req.user) {
    next(new UnauthorizedError());
    return;
  }
  next();
}

/** Требовать конкретную роль. */
export function requireRole(role: Role) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(new UnauthorizedError());
      return;
    }
    if (req.user.role !== role) {
      next(new ForbiddenError(`Требуется роль «${role}»`));
      return;
    }
    next();
  };
}

/** Требовать одну из перечисленных ролей. */
export function requireAnyRole(...roles: Role[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(new UnauthorizedError());
      return;
    }
    if (!roles.includes(req.user.role)) {
      next(new ForbiddenError(`Требуется одна из ролей: ${roles.join(', ')}`));
      return;
    }
    next();
  };
}
