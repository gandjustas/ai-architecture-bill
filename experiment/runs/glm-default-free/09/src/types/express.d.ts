import { Role } from '../modules/auth/auth.service';
import { Region } from '../lib/regions';

declare global {
  namespace Express {
    interface Request {
      /** Заполнено middleware requireAuth. */
      user?: { id: number; role: Role; region: Region };
    }
  }
}

export {};
