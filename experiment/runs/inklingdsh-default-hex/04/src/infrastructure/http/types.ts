import { Request } from 'express';
import { UserRole } from '../../domain/users/user';

declare global {
  namespace Express {
    interface Request {
      /** Set by the authenticate middleware after token verification. */
      user?: { id: string; email: string; role: UserRole };
    }
  }
}

export type AuthenticatedRequest = Request & { user: { id: string; email: string; role: UserRole } };
