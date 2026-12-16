import { Actor } from '../../shared/domain/actor';
import { User } from '../domain/user';

/** Порт хранилища пользователей. Реализация — users/infrastructure. */
export interface UserRepository {
  findById(id: string): Promise<User | null>;
  findByEmail(email: string): Promise<User | null>;
  /** Бросает ConflictError, если email уже занят. */
  save(user: User): Promise<void>;
}

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(password: string, hash: string): Promise<boolean>;
}

export interface TokenService {
  issue(actor: Actor): string;
  /**
   * Возвращает id пользователя из токена или null, если токен поддельный или просрочен.
   * Роль и регион берутся из хранилища при каждом запросе — они могут измениться.
   */
  verify(token: string): { userId: string } | null;
}
