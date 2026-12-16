import { ValidationError } from './errors';

export type Role = 'buyer' | 'admin' | 'manager' | 'support';

export const ROLES: readonly Role[] = ['buyer', 'admin', 'manager', 'support'];

export function parseRole(value: string): Role {
  if (!ROLES.includes(value as Role)) {
    throw new ValidationError(`Unknown role "${value}", expected one of ${ROLES.join(', ')}`);
  }
  return value as Role;
}

export interface Actor {
  userId: string;
  role: Role;
  region: string;
}
