import { Principal } from '../../shared/kernel/principal';
import { User } from '../domain/User';

/** Исходящие порты контекста users. Реализации лежат в users/infrastructure. */
export interface UserRepository {
  save(user: User): Promise<void>;
  findById(id: string): Promise<User | null>;
  findByEmail(email: string): Promise<User | null>;
}

export interface PasswordHasher {
  hash(plain: string): Promise<string>;
  verify(plain: string, hash: string): Promise<boolean>;
}

export interface TokenService {
  issue(principal: Principal): string;
  /** Возвращает null, если токен подделан или просрочен. */
  verify(token: string): Principal | null;
}
