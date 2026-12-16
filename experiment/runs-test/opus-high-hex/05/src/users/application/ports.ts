import type { Actor } from '../../shared/domain/Actor';

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(password: string, hash: string): Promise<boolean>;
}

export interface TokenService {
  issue(actor: Actor): string;
  /** Возвращает субъект токена или null, если токен невалиден или истёк. */
  verify(token: string): Actor | null;
}
