import type { UserRole } from '../domain/User';

export interface PasswordHasher {
  hash(plain: string): Promise<string>;
  verify(plain: string, hash: string): Promise<boolean>;
}

export interface TokenClaims {
  readonly userId: string;
  readonly role: UserRole;
}

export interface IssuedToken {
  readonly token: string;
  readonly expiresAt: Date;
}

export interface TokenService {
  issue(claims: TokenClaims): Promise<IssuedToken>;
  /** null, если токен поддельный, повреждён или просрочен. */
  verify(token: string): Promise<TokenClaims | null>;
}
