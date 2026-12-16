import { User } from './user';

export interface UserRepository {
  findById(id: string): Promise<User | null>;
  findByEmail(email: string): Promise<User | null>;
  /** Inserts or updates. Throws CONFLICT if the email is already taken. */
  save(user: User): Promise<void>;
}
