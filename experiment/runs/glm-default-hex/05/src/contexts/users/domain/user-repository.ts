import { User } from './user';

/** Port: persistence of users. Implementation lives in infrastructure. */
export interface UserRepository {
  findByEmail(email: string): Promise<User | null>;
  findById(id: string): Promise<User | null>;
  save(user: User): Promise<void>;
}
