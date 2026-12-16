import type { Actor } from '../../../shared/access.js';
import { AppError } from '../../../shared/errors.js';

export interface User extends Actor {
  email: string;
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
