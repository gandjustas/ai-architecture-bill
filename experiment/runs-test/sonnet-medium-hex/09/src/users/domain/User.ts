import { Role } from '../../shared/domain/actor';
import { validation } from '../../shared/domain/errors';

export interface User {
  id: string;
  email: string;
  passwordHash: string;
  role: Role;
  region: string | null;
  createdAt: Date;
}

export function normalizeEmail(email: unknown): string {
  if (typeof email !== 'string') throw validation('email is required');
  const e = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) || e.length > 254) throw validation('email is invalid');
  return e;
}
export function validatePassword(p: unknown): string {
  if (typeof p !== 'string' || p.length < 8 || p.length > 200) {
    throw validation('password must be 8-200 characters');
  }
  return p;
}
