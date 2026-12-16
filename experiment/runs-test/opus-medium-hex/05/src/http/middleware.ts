import { NextFunction, Request, RequestHandler, Response } from 'express';
import { Actor } from '../shared/domain/actor';
import { DomainError } from '../shared/domain/errors';

export type AuthenticateFn = (token: string | undefined) => Promise<Actor>;

/** Requires a valid bearer token and stores the actor in res.locals. */
export function requireAuth(authenticate: AuthenticateFn): RequestHandler {
  return async (req, res, next) => {
    const header = req.header('authorization');
    const token = header?.startsWith('Bearer ') ? header.slice(7).trim() : undefined;
    res.locals.actor = await authenticate(token);
    next();
  };
}

export const actorOf = (res: Response): Actor => res.locals.actor as Actor;

const STATUS: Record<DomainError['code'], number> = {
  VALIDATION: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  BUSINESS_RULE: 422,
};

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if (err instanceof DomainError) {
    res.status(STATUS[err.code]).json({ error: { code: err.code, message: err.message } });
    return;
  }
  if (err && typeof err === 'object' && (err as any).type === 'entity.parse.failed') {
    res.status(400).json({ error: { code: 'VALIDATION', message: 'malformed JSON body' } });
    return;
  }
  console.error(err);
  res.status(500).json({ error: { code: 'INTERNAL', message: 'internal server error' } });
}
