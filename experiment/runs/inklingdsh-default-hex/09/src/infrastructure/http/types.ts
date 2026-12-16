import { Request } from 'express';
import { UserRole } from '../../domain/users/user';

export interface AuthenticatedUser {
  id: string;
  email: string;
  role: UserRole;
  region: string | null;
}

declare global {
  namespace Express {
    interface Request {
      /** Set by the authenticate middleware after token verification. */
      user?: AuthenticatedUser;
    }
  }
}

export type AuthenticatedRequest = Request & { user: AuthenticatedUser };
