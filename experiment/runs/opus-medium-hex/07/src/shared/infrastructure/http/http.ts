import type { ErrorRequestHandler, NextFunction, Request, RequestHandler, Response } from 'express';
import { Actor, assertCan, Permission } from '../../domain/actor';
import { DomainError, ErrorKind, UnauthorizedError } from '../../domain/errors';

export type AsyncRoute = (req: Request, res: Response) => Promise<void>;

export function asyncHandler(route: AsyncRoute): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    route(req, res).catch(next);
  };
}

/** Функция аутентификации, которую предоставляет контекст users через свой контракт. */
export type Authenticate = (token: string) => Promise<Actor>;

export function createAuthMiddleware(authenticate: Authenticate): RequestHandler {
  return (req, res, next) => {
    const header = req.header('authorization') ?? '';
    const [scheme, token] = header.split(' ');
    if (scheme !== 'Bearer' || !token) {
      next(new UnauthorizedError('Требуется заголовок Authorization: Bearer <token>'));
      return;
    }
    authenticate(token)
      .then((actor) => {
        res.locals.actor = actor;
        next();
      })
      .catch(next);
  };
}

/**
 * Ранний отказ на уровне HTTP. Это лишь удобство: use case всё равно сам
 * проверяет право, поэтому забытый guard не открывает доступ.
 */
export function requirePermission(permission: Permission): RequestHandler {
  return (_req, res, next) => {
    try {
      assertCan(actorOf(res), permission);
      next();
    } catch (error) {
      next(error);
    }
  };
}

export function actorOf(res: Response): Actor {
  const actor = res.locals.actor as Actor | undefined;
  if (!actor) {
    throw new UnauthorizedError('Требуется аутентификация');
  }
  return actor;
}

const STATUS_BY_KIND: Record<ErrorKind, number> = {
  VALIDATION: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  UNPROCESSABLE: 422,
};

export const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
  if (error instanceof DomainError) {
    res.status(STATUS_BY_KIND[error.kind]).json({ error: { code: error.code, message: error.message } });
    return;
  }
  if (error && typeof error === 'object' && (error as { type?: string }).type === 'entity.parse.failed') {
    res.status(400).json({ error: { code: 'INVALID_JSON', message: 'Некорректный JSON в теле запроса' } });
    return;
  }
  console.error(error);
  res.status(500).json({ error: { code: 'INTERNAL', message: 'Внутренняя ошибка сервера' } });
};
