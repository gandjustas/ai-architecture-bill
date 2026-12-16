import { ValidationError } from '../../../shared/errors.js';

export const USER_ROLES = ['buyer', 'manager', 'support', 'admin'] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const DEFAULT_ROLE: UserRole = 'buyer';

export function isUserRole(value: unknown): value is UserRole {
  return typeof value === 'string' && (USER_ROLES as readonly string[]).includes(value);
}

/** Roles allowed to see every order regardless of owner (manager, admin). */
export function canViewAllOrders(role: UserRole): boolean {
  return role === 'manager' || role === 'admin';
}

/** Roles allowed to see the payments of any order (support, admin). */
export function canViewAllPayments(role: UserRole): boolean {
  return role === 'support' || role === 'admin';
}

/** Roles allowed to cancel any order regardless of owner (admin only). */
export function canCancelAnyOrder(role: UserRole): boolean {
  return role === 'admin';
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** A user as exposed by the system (never contains the password hash). */
export interface PublicUser {
  id: string;
  email: string;
  role: UserRole;
  createdAt: Date;
}

/** A user as stored by the persistence layer. */
export interface User extends PublicUser {
  passwordHash: string;
}

export function toPublicUser(user: User): PublicUser {
  return {
    id: user.id,
    email: user.email,
    role: user.role,
    createdAt: user.createdAt,
  };
}

export function assertValidEmail(email: unknown): asserts email is string {
  if (typeof email !== 'string' || !EMAIL_RE.test(email.trim())) {
    throw new ValidationError('valid email is required');
  }
}

export const MIN_PASSWORD_LENGTH = 8;

export function assertValidPassword(password: unknown): asserts password is string {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    throw new ValidationError(`password must be at least ${MIN_PASSWORD_LENGTH} characters`);
  }
}
