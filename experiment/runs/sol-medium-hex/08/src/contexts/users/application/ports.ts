import type { Actor } from '../../../shared/access.js';
import type { User } from '../domain/user.js';

export interface StoredUser extends User {
  passwordHash: string;
}

export interface UserRepository {
  create(user: StoredUser): Promise<boolean>;
  findByEmail(email: string): Promise<StoredUser | undefined>;
}

export interface SessionRepository {
  create(userId: string, tokenHash: string, expiresAt: Date): Promise<void>;
  findActiveUser(tokenHash: string): Promise<User | undefined>;
}

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  matches(password: string, hash: string): Promise<boolean>;
}

export interface SessionTokens {
  issue(): string;
  hash(token: string): string;
}

export type SessionActor = Actor;

export interface SessionAuthenticator {
  authenticate(token: string): Promise<SessionActor>;
}
