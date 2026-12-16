import { Role } from '../modules/auth/auth.service';

declare global {
  namespace Express {
    interface Request {
      /** Заполнено middleware requireAuth. */
      user?: { id: number; role: Role };
    }
  }
}

export {};
