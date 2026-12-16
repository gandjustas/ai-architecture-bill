import { User } from './user';

/** Repository port for the users context. Implemented in infrastructure. */
export interface UserRepository {
  findByEmail(email: string): Promise<User | null>;
  findById(id: string): Promise<User | null>;
  save(user: User): Promise<User>;
}
