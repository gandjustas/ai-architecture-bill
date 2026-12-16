import { Role } from '../../shared/kernel/principal';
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

/**
 * Что подтверждает токен: кто пользователь. Роль и регион в токене не доверяются - при каждом запросе
 * Principal собирается из актуальной записи пользователя (см. AuthenticateToken).
 */
export interface TokenSubject {
  userId: string;
  role: Role;
}

export interface TokenService {
  issue(subject: TokenSubject): string;
  /** Возвращает null, если токен подделан или просрочен. */
  verify(token: string): TokenSubject | null;
}
