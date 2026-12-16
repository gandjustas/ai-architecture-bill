import { NextFunction, Request, RequestHandler, Response } from 'express';
import { unauthenticatedError } from '../../shared/kernel/errors';
import { AuthenticateToken } from '../../users/application/use-cases';

/** Authentication middleware: resolves the bearer token into a Principal for controllers. */
export function createAuthMiddleware(authenticate: AuthenticateToken): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const header = req.headers.authorization ?? '';
      const match = /^Bearer\s+(.+)$/i.exec(header);
      if (!match) {
        throw unauthenticatedError('missing_token', 'Authorization: Bearer <token> header is required');
      }
      res.locals.principal = await authenticate.execute(match[1].trim());
      next();
    } catch (error) {
      next(error);
    }
  };
}
