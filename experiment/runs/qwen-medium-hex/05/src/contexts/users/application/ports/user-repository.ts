import { User, UserRole } from '../../domain/user';

export interface UserRepository {
  findByEmail(email: string): Promise<User | null>;
  findById(id: string): Promise<User | null>;
  add(user: User): Promise<void>;
  updateRole(userId: string, role: UserRole): Promise<boolean>;
}
