import { ErrorRequestHandler, Request, RequestHandler, Response } from 'express';
import { ConflictError, ForbiddenError, NotFoundError, UnauthorizedError, ValidationError } from '../kernel/errors';
import { Authenticator, Principal, Role } from '../kernel/principal';

/** Оборачивает async-обработчик, чтобы ошибки попадали в errorHandler. */
export const asyncHandler =
  (fn: (req: Request, res: Response) => Promise<void>): RequestHandler =>
  (req, res, next) => {
    fn(req, res).catch(next);
  };

/** Middleware: требует заголовок Authorization: Bearer <token>, кладёт Principal в res.locals. */
export function authenticate(authenticator: Authenticator): RequestHandler {
  return (req, res, next) => {
    const header = req.header('authorization') ?? '';
    const match = /^Bearer\s+(.+)$/i.exec(header);
    if (!match) return next(new UnauthorizedError());

    authenticator
      .authenticate(match[1] as string)
      .then((principal) => {
        if (!principal) throw new UnauthorizedError('Invalid or expired token');
        res.locals.principal = principal;
        next();
      })
      .catch(next);
  };
}

export function requireRole(role: Role): RequestHandler {
  return (_req, res, next) => {
    const principal = res.locals.principal as Principal | undefined;
    if (!principal) return next(new UnauthorizedError());
    if (principal.role !== role) return next(new ForbiddenError(`Requires role: ${role}`));
    next();
  };
}

export function principalOf(res: Response): Principal {
  const principal = res.locals.principal as Principal | undefined;
  if (!principal) throw new UnauthorizedError();
  return principal;
}

/** Единое отображение ошибок приложения в HTTP-статусы. */
export function errorHandler(): ErrorRequestHandler {
  return (error: unknown, _req, res, _next) => {
    if (error instanceof ValidationError) return void sendError(res, 400, error.code, error.message);
    if (error instanceof UnauthorizedError) return void sendError(res, 401, error.code, error.message);
    if (error instanceof ForbiddenError) return void sendError(res, 403, error.code, error.message);
    if (error instanceof NotFoundError) return void sendError(res, 404, error.code, error.message);
    if (error instanceof ConflictError) return void sendError(res, 409, error.code, error.message);

    const type = (error as { type?: string } | null)?.type;
    if (type === 'entity.parse.failed' || type === 'entity.too.large') {
      return void sendError(res, 400, 'BAD_REQUEST', 'Malformed JSON body');
    }

    console.error(error);
    sendError(res, 500, 'INTERNAL_ERROR', 'Internal server error');
  };
}

function sendError(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({ error: { code, message } });
}
