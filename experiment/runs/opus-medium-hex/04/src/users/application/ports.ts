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
  /** Возвращает null, если токен поддельный или просрочен. */
  verify(token: string): Actor | null;
}
