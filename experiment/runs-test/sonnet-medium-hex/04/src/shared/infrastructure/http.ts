import { NextFunction, Request, Response } from 'express';
import { AppError } from '../domain/errors';
import { Actor } from '../domain/actor';

export type AuthenticateFn = (token: string) => Promise<Actor>;

const STATUS: Record<string, number> = {
  validation: 400, unauthorized: 401, payment_failed: 402, forbidden: 403, not_found: 404, conflict: 409
};

export const wrap =
  (fn: (req: Request, res: Response) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction) => {
    fn(req, res).catch(next);
  };

export function authMiddleware(authenticate: AuthenticateFn) {
  return (req: Request, res: Response, next: NextFunction) => {
    const h = req.headers.authorization ?? '';
    const m = /^Bearer (.+)$/.exec(h);
    if (!m) return next(new AppError('unauthorized', 'Authentication required'));
    authenticate(m[1]).then(
      (actor) => { res.locals.actor = actor; next(); },
      next
    );
  };
}
export const actorOf = (res: Response): Actor => res.locals.actor;

export function errorHandler(err: any, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof AppError) {
    res.status(STATUS[err.kind] ?? 400).json({ error: { code: err.code, message: err.message } });
    return;
  }
  if (err && err.type === 'entity.parse.failed') {
    res.status(400).json({ error: { code: 'validation', message: 'Invalid JSON' } });
    return;
  }
  console.error(err);
  res.status(500).json({ error: { code: 'internal', message: 'Internal error' } });
}
