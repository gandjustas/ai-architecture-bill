import { AppError } from '../shared/errors';

export type Role = 'customer' | 'admin';
export type User = { id: string; email: string; role: Role };
export type Account = User & { passwordHash: string };

export function normalizeEmail(email: string): string {
  const normalized = email.trim().toLowerCase();
  if (normalized.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
    throw new AppError('INVALID_INPUT', 'Enter a valid email address');
  }
  return normalized;
}

export function validatePassword(password: string): void {
  if (password.length < 8 || password.length > 128) {
    throw new AppError('INVALID_INPUT', 'Password must be 8–128 characters long');
  }
}
