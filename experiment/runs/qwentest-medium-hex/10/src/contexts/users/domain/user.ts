import { Role } from '../../../shared/actor';
import { ValidationError } from '../../../shared/errors';

export interface User {
  id: string;
  email: string;
  passwordHash: string;
  role: Role;
  region: string | null;
  createdAt: Date;
}

export interface PublicUser {
  id: string;
  email: string;
  role: Role;
  region: string | null;
}

export function toPublicUser(user: User): PublicUser {
  return { id: user.id, email: user.email, role: user.role, region: user.region };
}

export function normalizeEmail(email: unknown): string {
  if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
    throw new ValidationError('invalid email');
  }
  return email.trim().toLowerCase();
}

export function assertValidPassword(password: unknown): asserts password is string {
  if (typeof password !== 'string' || password.length < 8) {
    throw new ValidationError('password must be at least 8 characters');
  }
}

export function parseRegion(value: unknown, required: boolean): string | null {
  if (value === undefined || value === null || value === '') {
    if (required) {
      throw new ValidationError('region is required');
    }
    return null;
  }
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new ValidationError('region must be a non-empty string');
  }
  return value.trim();
}
