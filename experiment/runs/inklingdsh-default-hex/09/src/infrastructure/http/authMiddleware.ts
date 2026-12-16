import { NextFunction, Request, Response } from 'express';
import { AuthTokenService } from '../../application/users/ports/authToken';
import { UserRole } from '../../domain/users/user';
import { ForbiddenError, UnauthorizedError } from '../../domain/shared/errors';

export function authenticate(tokenService: AuthTokenService) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const header = req.headers.authorization;
      if (!header || !header.startsWith('Bearer ')) throw new UnauthorizedError('Missing bearer token');
      const token = header.slice('Bearer '.length).trim();
      const payload = await tokenService.verify(token);
      req.user = { id: payload.userId, email: payload.email, role: payload.role as UserRole, region: payload.region ?? null };
      next();
    } catch (err) {
      next(err instanceof UnauthorizedError ? err : new UnauthorizedError('Invalid or expired token'));
    }
  };
}

/** Requires the authenticated user to hold one of the given roles. */
export function requireRoles(...roles: UserRole[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) return next(new UnauthorizedError());
    if (!roles.includes(req.user.role)) return next(new ForbiddenError('Insufficient role'));
    next();
  };
}
