import { Role } from '../shared/actor';
import { User } from './user';

/**
 * Outbound ports of the "users" context.
 * Implementations live in the infrastructure layer (adapters).
 */

export interface UserRepository {
  findByEmail(email: string): Promise<User | null>;
  findById(id: string): Promise<User | null>;
  save(user: User): Promise<void>;
}

export interface PasswordHasher {
  hash(plain: string): Promise<string>;
  compare(plain: string, hash: string): Promise<boolean>;
}

export interface TokenPayload {
  sub: string;
  role: Role;
  region: string;
}

export interface TokenService {
  issue(payload: TokenPayload): string;
  verify(token: string): TokenPayload;
}