import { forbiddenError } from './errors';

export type Role = 'customer' | 'admin';

/** Authenticated caller, passed into use cases by driving adapters. */
export interface Principal {
  readonly userId: string;
  readonly role: Role;
}

export function requireRole(principal: Principal, role: Role): void {
  if (principal.role !== role) {
    throw forbiddenError('forbidden', `This action requires the "${role}" role`);
  }
}
