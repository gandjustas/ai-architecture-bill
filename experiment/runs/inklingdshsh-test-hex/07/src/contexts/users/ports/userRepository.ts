import type { User, UserRole } from '../domain/user.js';
import type { TransactionHandle } from '../../../shared/transaction.js';

/** Persistence port for the users context. */
export interface UsersRepository {
  findByEmail(email: string, exec?: TransactionHandle): Promise<User | null>;
  findById(id: string, exec?: TransactionHandle): Promise<User | null>;
  create(
    data: { email: string; passwordHash: string; role: UserRole },
    exec?: TransactionHandle,
  ): Promise<User>;
}
