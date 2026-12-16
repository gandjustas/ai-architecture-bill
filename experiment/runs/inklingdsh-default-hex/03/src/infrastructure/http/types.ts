import { Request } from 'express';

declare global {
  namespace Express {
    interface Request {
      /** Set by the authenticate middleware after token verification. */
      user?: { id: string; email: string; role: 'customer' | 'admin' };
    }
  }
}

export type AuthenticatedRequest = Request & { user: { id: string; email: string; role: 'customer' | 'admin' } };
