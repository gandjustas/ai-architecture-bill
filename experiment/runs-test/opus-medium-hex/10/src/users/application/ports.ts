import { Actor } from '../../shared/domain/actor';

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(password: string, hash: string): Promise<boolean>;
}

export interface TokenService {
  issue(actor: Actor): string;
  /** Returns null when the token is malformed, forged or expired. */
  verify(token: string): { userId: string } | null;
}
