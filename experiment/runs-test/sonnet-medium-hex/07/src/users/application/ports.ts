import { Actor } from '../../shared/domain/actor';
import { User } from '../domain/User';

export interface UserRepository {
  /** Returns false if email already taken. */
  create(user: User): Promise<boolean>;
  findByEmail(email: string): Promise<User | null>;
  findById(id: string): Promise<User | null>;
}
export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(password: string, hash: string): Promise<boolean>;
}
export interface TokenService {
  issue(actor: Actor): string;
  verify(token: string): Actor | null;
}
