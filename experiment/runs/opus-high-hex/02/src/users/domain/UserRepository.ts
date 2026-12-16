import type { Email } from './Email';
import type { User } from './User';

/** Порт хранилища пользователей. Реализация — в infrastructure. */
export interface UserRepository {
  findById(id: string): Promise<User | null>;
  findByEmail(email: Email): Promise<User | null>;
  /** Бросает EmailAlreadyRegisteredError, если email уже занят. */
  add(user: User): Promise<void>;
}
