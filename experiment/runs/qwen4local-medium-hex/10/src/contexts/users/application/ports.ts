import { User, Role } from '../domain/user';
import { Region } from '../../../shared/region';

/**
 * bounded context: users — порты (интерфейсы).
 * Реализации лежат в infrastructure (PostgreSQL, Node crypto).
 */

export interface UserRepository {
  findByEmail(email: string): Promise<User | null>;
  findById(id: string): Promise<User | null>;
  save(user: User): Promise<void>;
}

/** Хэширование паролей: домен не знает, какой алгоритм используется. */
export interface PasswordHasher {
  hash(password: string): Promise<string>;
  compare(password: string, hash: string): Promise<boolean>;
}

export interface TokenPayload {
  userId: string;
  role: Role;
  region: Region;
}

/** Выпуск и проверка токенов доступа (реализация — инфраструктура). */
export interface TokenService {
  sign(payload: TokenPayload, ttlSeconds?: number): string;
  /** Бросает UnauthorizedError, если токен невалиден или истёк. */
  verify(token: string): TokenPayload;
}
