import { ValidationError } from '../shared/errors';
import { normalizeRegion } from '../shared/region';

export type UserRole = 'customer' | 'manager' | 'support' | 'admin';

const ROLES: readonly UserRole[] = ['customer', 'manager', 'support', 'admin'];

export interface User {
  readonly id: string;
  readonly email: string;
  readonly passwordHash: string;
  readonly role: UserRole;
  /**
   * The region the user belongs to — used for region-scoped access
   * (manager/admin see+cancel their region's orders, support sees their region's payments).
   * Optional: customers may not set one; staff regions are assigned manually (like roles).
   */
  readonly region: string | null;
  readonly createdAt: Date;
}

export interface CreateUserInput {
  readonly id: string;
  readonly email: string;
  readonly passwordHash: string;
  readonly role?: UserRole;
  readonly region?: string | null;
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
    region: normalizeRegion(input.region, 'Region'),
    createdAt: input.createdAt ?? new Date(),
  };
}
