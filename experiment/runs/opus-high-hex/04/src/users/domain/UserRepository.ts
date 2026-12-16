import type { Page } from '../../shared/domain/Page';
import type { Email } from './Email';
import type { User } from './User';

/** Порт хранилища пользователей. Реализация — в infrastructure. */
export interface UserRepository {
  findById(id: string): Promise<User | null>;
  findByEmail(email: Email): Promise<User | null>;
  /** Загружает пользователя с блокировкой до конца текущей транзакции. */
  lockById(id: string): Promise<User | null>;
  list(page: Page): Promise<User[]>;
  /** Бросает EmailAlreadyRegisteredError, если email уже занят. */
  add(user: User): Promise<void>;
  update(user: User): Promise<void>;
}
