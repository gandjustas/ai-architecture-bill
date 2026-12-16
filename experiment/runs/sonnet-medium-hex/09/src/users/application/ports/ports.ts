import { Actor } from '../../../shared/domain/ports';
import { User } from '../../domain/User';

export interface UserRepository {
  findById(id: string): Promise<User | null>;
  findByEmail(email: string): Promise<User | null>;
  /** Возвращает false, если email уже занят. */
  insert(user: User): Promise<boolean>;
}

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(password: string, hash: string): Promise<boolean>;
}

export interface TokenService {
  issue(actor: Actor): string;
  /** Бросает ошибку, если токен недействителен. */
  verify(token: string): Actor;
}
