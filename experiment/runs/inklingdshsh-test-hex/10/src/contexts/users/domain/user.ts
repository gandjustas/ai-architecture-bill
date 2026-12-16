import { ValidationError } from '../../../shared/errors.js';

export const USER_ROLES = ['buyer', 'manager', 'support', 'admin'] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const DEFAULT_ROLE: UserRole = 'buyer';

export function isUserRole(value: unknown): value is UserRole {
  return typeof value === 'string' && (USER_ROLES as readonly string[]).includes(value);
}

/** Roles allowed to see orders across owners — region-scoped (manager, admin). */
export function canViewAllOrders(role: UserRole): boolean {
  return role === 'manager' || role === 'admin';
}

/** Roles allowed to see payments across owners — region-scoped (support, admin). */
export function canViewAllPayments(role: UserRole): boolean {
  return role === 'support' || role === 'admin';
}

/** Roles allowed to cancel orders across owners — region-scoped (manager, admin). */
export function canCancelAnyOrder(role: UserRole): boolean {
  return role === 'manager' || role === 'admin';
}

/** Region of a user / an order of the same kind — case-insensitive, trimmed. */
export function sameRegion(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** A user as exposed by the system (never contains the password hash). */
export interface PublicUser {
  id: string;
  email: string;
  role: UserRole;
  /** Business region the user operates in (matched against an order's delivery region). */
  region: string | null;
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
    region: user.region,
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

export const MAX_REGION_LENGTH = 100;

/** Normalize an optional region (trim, empty → null). Non-string values are rejected. */
export function normalizeRegion(input: unknown): string | null {
  if (input === undefined || input === null) return null;
  if (typeof input !== 'string') {
    throw new ValidationError('region must be a string');
  }
  const trimmed = input.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > MAX_REGION_LENGTH) {
    throw new ValidationError(`region must be at most ${MAX_REGION_LENGTH} characters`);
  }
  return trimmed;
}

/** Normalize a required region; throws when absent/empty. */
export function requireRegion(input: unknown, field = 'region'): string {
  const region = normalizeRegion(input);
  if (!region) {
    throw new ValidationError(`${field} is required`);
  }
  return region;
}
