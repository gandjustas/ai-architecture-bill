import { ValidationError } from '../../../shared/errors';

export type UserRole = 'customer' | 'admin';

/** Authenticated principal passed into use cases from the presentation layer. */
export interface Actor {
  userId: string;
  role: UserRole;
  email: string;
}

export interface User {
  id: string;
  email: string;
  passwordHash: string;
  role: UserRole;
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
