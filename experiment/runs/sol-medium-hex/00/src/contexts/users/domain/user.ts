import { AppError } from '../../../shared/errors.js';

export type Role = 'buyer' | 'admin';

export interface User {
  id: string;
  email: string;
  role: Role;
}

export interface Credentials {
  email: string;
  password: string;
}

export function credentials(email: unknown, password: unknown): Credentials {
  const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (normalizedEmail.length > 254 || !/^[^\s@\0]+@[^\s@\0]+\.[^\s@\0]+$/.test(normalizedEmail)) {
    throw new AppError('INVALID_INPUT', 'Enter a valid email address');
  }
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
    throw new AppError('INVALID_INPUT', 'Password must be between 8 and 128 characters');
  }
  return { email: normalizedEmail, password };
}
