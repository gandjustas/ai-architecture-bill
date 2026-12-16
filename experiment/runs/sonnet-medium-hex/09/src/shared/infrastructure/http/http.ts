import { NextFunction, Request, RequestHandler, Response } from 'express';
import { Actor, Role } from '../../domain/ports';
import {
  ConflictError, DomainError, ForbiddenError, NotFoundError, UnauthorizedError, ValidationError,
} from '../../domain/errors';

/** Порт аутентификации, который реализует контекст users (users/application/public-api). */
export interface TokenAuthenticator {
  authenticate(token: string): Actor;
}

export type AuthedRequest = Request & { actor: Actor };

export const asyncHandler =
  (fn: (req: Request, res: Response) => Promise<void>): RequestHandler =>
  (req, res, next) => { fn(req, res).catch(next); };

export function authMiddleware(auth: TokenAuthenticator): RequestHandler {
  return (req, _res, next) => {
    try {
      const header = req.header('authorization') ?? '';
      const match = /^Bearer (.+)$/.exec(header);
      if (!match) throw new UnauthorizedError();
      (req as AuthedRequest).actor = auth.authenticate(match[1]);
      next();
    } catch (e) { next(e); }
  };
}

export function requireRole(role: Role): RequestHandler {
  return (req, _res, next) => {
    if ((req as AuthedRequest).actor?.role !== role) return next(new ForbiddenError());
    next();
  };
}

export const actorOf = (req: Request): Actor => (req as AuthedRequest).actor;

// ---- простая валидация тела запроса ----
export const str = (v: unknown, field: string, opts: { optional?: boolean } = {}): string => {
  if (v === undefined && opts.optional) return '';
  if (typeof v !== 'string') throw new ValidationError(`${field}: ожидается строка`);
  return v;
};
export const int = (v: unknown, field: string): number => {
  if (typeof v !== 'number' || !Number.isSafeInteger(v)) throw new ValidationError(`${field}: ожидается целое число`);
  return v;
};

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if (err instanceof DomainError) {
    const status =
      err instanceof ValidationError ? 400 :
      err instanceof UnauthorizedError ? 401 :
      err instanceof ForbiddenError ? 403 :
      err instanceof NotFoundError ? 404 :
      err instanceof ConflictError ? 409 : 400;
    res.status(status).json({ error: { code: err.code, message: err.message } });
    return;
  }
  console.error(err);
  res.status(500).json({ error: { code: 'INTERNAL', message: 'Внутренняя ошибка' } });
}
