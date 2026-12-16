import { NextFunction, Request, Response } from 'express';
import { AuthTokenService } from '../../application/users/ports/authToken';
import { ForbiddenError, UnauthorizedError } from '../../domain/shared/errors';

export function authenticate(tokenService: AuthTokenService) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const header = req.headers.authorization;
      if (!header || !header.startsWith('Bearer ')) throw new UnauthorizedError('Missing bearer token');
      const token = header.slice('Bearer '.length).trim();
      const payload = await tokenService.verify(token);
      req.user = { id: payload.userId, email: payload.email, role: payload.role as 'customer' | 'admin' };
      next();
    } catch (err) {
      next(err instanceof UnauthorizedError ? err : new UnauthorizedError('Invalid or expired token'));
    }
  };
}

export function requireRole(...roles: Array<'customer' | 'admin'>) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) return next(new UnauthorizedError());
    if (!roles.includes(req.user.role)) return next(new ForbiddenError('Insufficient role'));
    next();
  };
}
