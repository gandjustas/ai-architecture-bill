import { ValidationError } from '../shared/errors';

export type UserRole = 'customer' | 'manager' | 'support' | 'admin';

const ROLES: readonly UserRole[] = ['customer', 'manager', 'support', 'admin'];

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
  const role = input.role ?? 'customer';
  if (!ROLES.includes(role)) {
    throw new ValidationError(`Unsupported role: ${role}`);
  }
  return {
    id: input.id,
    email,
    passwordHash: input.passwordHash,
    role,
    createdAt: input.createdAt ?? new Date(),
  };
}
