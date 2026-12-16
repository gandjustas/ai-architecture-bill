import { ValidationError } from '../shared/errors';

export type UserRole = 'customer' | 'admin';

export interface User {
  readonly id: string;
  readonly email: string;
  readonly passwordHash: string;
  readonly role: UserRole;
  readonly createdAt: Date;
}

export interface CreateUserInput {
  readonly id: string;
  readonly email: string;
  readonly passwordHash: string;
  readonly role?: UserRole;
  readonly createdAt?: Date;
}

export function createUser(input: CreateUserInput): User {
  const email = input.email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new ValidationError('Invalid email address');
  }
  if (!input.passwordHash) {
    throw new ValidationError('Password hash is required');
  }
  if (!input.id) {
    throw new ValidationError('User id is required');
  }
  return {
    id: input.id,
    email,
    passwordHash: input.passwordHash,
    role: input.role ?? 'customer',
    createdAt: input.createdAt ?? new Date(),
  };
}
