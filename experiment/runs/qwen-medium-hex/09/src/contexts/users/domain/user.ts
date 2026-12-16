import { Role } from '../../../shared/domain/actor';
import { ValidationError } from '../../../shared/domain/errors';

export type UserRole = Role;

export interface User {
  id: string;
  email: string;
  passwordHash: string;
  role: UserRole;
  region: string;
  createdAt: Date;
}

export function normalizeRegion(region: string): string {
  const normalized = region.trim();
  if (normalized === '') {
    throw new ValidationError('Region must not be empty');
  }
  return normalized;
}

export function normalizeEmail(email: string): string {
  const normalized = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
    throw new ValidationError('Invalid email');
  }
  return normalized;
}

export function assertValidPassword(password: string): void {
  if (password.length < 8) {
    throw new ValidationError('Password must be at least 8 characters long');
  }
}
