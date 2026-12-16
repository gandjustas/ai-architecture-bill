import type { User } from './User';

export interface UserRepository {
  findById(id: string): Promise<User | null>;
  findByEmail(email: string): Promise<User | null>;
  /** Сохраняет нового пользователя. Бросает EmailAlreadyTakenError при дубликате email. */
  add(user: User): Promise<void>;
  /** Сохраняет изменения существующего пользователя (роль). */
  save(user: User): Promise<void>;
  list(): Promise<User[]>;
}
