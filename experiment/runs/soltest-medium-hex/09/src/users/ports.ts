import type { User } from './contract';
import type { Account } from './domain';

export interface UsersRepository {
  insert(account: Account): Promise<boolean>;
  findAccount(email: string): Promise<Account | null>;
  setRegion(email: string, region: string): Promise<boolean>;
  addSession(userId: string, tokenHash: string, expiresAt: Date): Promise<void>;
  findSession(tokenHash: string, now: Date): Promise<User | null>;
}

export interface Credentials {
  hashPassword(password: string): Promise<string>;
  verifyPassword(password: string, hash: string): Promise<boolean>;
  newToken(): string;
  hashToken(token: string): string;
}
