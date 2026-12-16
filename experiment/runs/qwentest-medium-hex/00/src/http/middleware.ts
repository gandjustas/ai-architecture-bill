import { NextFunction, Request, RequestHandler, Response } from 'express';
import { Actor } from '../shared/actor';
import { DomainError, ForbiddenError, UnauthorizedError } from '../shared/errors';
import { Authenticate } from '../contexts/users/application/usecases';

declare global {
  namespace Express {
    interface Request {
      actor?: Actor;
    }
  }
}

export function authRequired(authenticate: Authenticate): RequestHandler {
  return (req, _res, next) => {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      next(new UnauthorizedError('missing bearer token'));
      return;
    }
    try {
      req.actor = authenticate.execute(header.slice('Bearer '.length));
      next();
    } catch (error) {
      next(error);
    }
  };
}

export const adminOnly: RequestHandler = (req, _res, next) => {
  if (req.actor?.role !== 'admin') {
    next(new ForbiddenError('admin role required'));
    return;
  }
  next();
};

const STATUS_BY_CODE: Record<string, number> = {
  validation: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  payment_declined: 402,
};

export function errorHandler(error: unknown, _req: Request, res: Response, next: NextFunction): void {
  if (res.headersSent) {
    next(error);
    return;
  }
  if (error instanceof DomainError) {
    res.status(STATUS_BY_CODE[error.code] ?? 500).json({ error: error.message });
    return;
  }
  console.error(error);
  res.status(500).json({ error: 'internal server error' });
}
