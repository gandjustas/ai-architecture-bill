import type { UserRole } from '../domain/user.js';

export interface TokenPayload {
  userId: string;
  email: string;
  role: UserRole;
  /** Business region the user operates in (null when unset). */
  region: string | null;
}

/** Token issuing/verification port (authentication mechanism is an
 *  infrastructure concern). */
export interface TokenService {
  issue(payload: TokenPayload): string;
  verify(token: string): TokenPayload | null;
}
