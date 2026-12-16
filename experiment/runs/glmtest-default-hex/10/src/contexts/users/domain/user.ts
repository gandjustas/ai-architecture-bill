import { ValidationError } from '../../../shared/errors';
import { Region } from '../../../shared/regions';

export const USER_ROLES = ['customer', 'manager', 'support', 'admin'] as const;

export type UserRole = (typeof USER_ROLES)[number];

const ROLE_VALUES: readonly string[] = USER_ROLES;

export function parseUserRole(raw: unknown): UserRole | null {
  return typeof raw === 'string' && ROLE_VALUES.includes(raw) ? (raw as UserRole) : null;
}

/** Authenticated principal passed into use cases from the presentation layer. */
export interface Actor {
  userId: string;
  role: UserRole;
  email: string;
  region: Region;
}

export interface User {
  id: string;
  email: string;
  passwordHash: string;
  role: UserRole;
  region: Region;
  createdAt: Date;
}

export function validateEmail(raw: unknown): string {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new ValidationError('email is required');
  }
  const email = raw.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new ValidationError('email is invalid');
  }
  return email;
}

export function validatePassword(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length < 8 || raw.length > 128) {
    throw new ValidationError('password must be between 8 and 128 characters');
  }
  return raw;
}
