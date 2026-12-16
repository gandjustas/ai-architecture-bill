import type { RequestHandler, Response } from 'express';
import { ForbiddenError, UnauthorizedError } from '../../shared/domain/errors';
import { hasPermission, type Permission, type Principal } from '../../shared/application/Principal';
import { asyncHandler } from './asyncHandler';

/** Порт проверки токена; реализацию предоставляет контекст users. */
export interface Authenticator {
  authenticate(token: string): Promise<Principal | null>;
}

/**
 * Если пришёл заголовок Authorization: Bearer <token>, проверяет токен и
 * кладёт Principal в res.locals. Без заголовка запрос остаётся анонимным.
 */
export function authentication(authenticator: Authenticator): RequestHandler {
  return asyncHandler(async (req, res, next) => {
    const header = req.header('authorization');
    if (header !== undefined) {
      const [scheme, token, ...rest] = header.trim().split(/\s+/);
      if (scheme?.toLowerCase() !== 'bearer' || !token || rest.length > 0) {
        throw new UnauthorizedError('Malformed Authorization header');
      }
      const principal = await authenticator.authenticate(token);
      if (!principal) throw new UnauthorizedError('Invalid or expired token');
      res.locals.principal = principal;
    }
    next();
  });
}

export const requireAuth: RequestHandler = (_req, res, next) => {
  if (!res.locals.principal) {
    next(new UnauthorizedError('Authentication required'));
    return;
  }
  next();
};

/**
 * Быстрый отказ на уровне маршрута. Это лишь удобство: решающая проверка права
 * выполняется в use case, поэтому правило не обойти, вызвав use case иначе.
 */
export function requirePermission(permission: Permission): RequestHandler {
  return (_req, res, next) => {
    const principal = res.locals.principal as Principal | undefined;
    if (!principal) {
      next(new UnauthorizedError('Authentication required'));
      return;
    }
    if (!hasPermission(principal, permission)) {
      next(new ForbiddenError(`Permission "${permission}" is required`));
      return;
    }
    next();
  };
}

export function principalOf(res: Response): Principal {
  const principal = res.locals.principal as Principal | undefined;
  if (!principal) throw new UnauthorizedError('Authentication required');
  return principal;
}
