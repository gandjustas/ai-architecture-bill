import type { User, UserRole } from '../domain/user.js';
import type { TransactionHandle } from '../../../shared/transaction.js';

/** Persistence port for the users context. */
export interface UsersRepository {
  findByEmail(email: string, exec?: TransactionHandle): Promise<User | null>;
  findById(id: string, exec?: TransactionHandle): Promise<User | null>;
  create(
    data: { email: string; passwordHash: string; role: UserRole; region?: string | null },
    exec?: TransactionHandle,
  ): Promise<User>;
  /** Backfill/set the region of an existing user (used by seeding). */
  setRegion(id: string, region: string, exec?: TransactionHandle): Promise<User>;
}
