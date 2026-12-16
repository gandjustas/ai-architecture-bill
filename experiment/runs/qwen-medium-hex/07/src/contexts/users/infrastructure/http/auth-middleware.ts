import { RequestHandler } from 'express';
import { ForbiddenError, UnauthorizedError } from '../../../../shared/domain/errors';
import { Authenticate } from '../../application/use-cases/authenticate';

export function requireAuth(authenticate: Authenticate): RequestHandler {
  return (req, _res, next) => {
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) {
      next(new UnauthorizedError('Missing bearer token'));
      return;
    }
    try {
      req.auth = authenticate.execute(header.slice('Bearer '.length));
      next();
    } catch (err) {
      next(err);
    }
  };
}

export const requireAdmin: RequestHandler = (req, _res, next) => {
  if (req.auth?.role !== 'admin') {
    next(new ForbiddenError('Admin role required'));
    return;
  }
  next();
};

export const requireManagerOrAdmin: RequestHandler = (req, _res, next) => {
  if (req.auth?.role !== 'admin' && req.auth?.role !== 'manager') {
    next(new ForbiddenError('Manager or admin role required'));
    return;
  }
  next();
};
