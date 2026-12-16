import { forbiddenError } from './errors';

/**
 * Who a user is in the shop:
 * - customer: shops (cart, checkout, pays and cancels their own orders)
 * - manager: sees all orders
 * - support: sees payments
 * - admin: manages the catalog and users, can cancel any order
 * What each role may do in a context is decided by that context's use cases.
 */
export const ROLES = ['customer', 'manager', 'support', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value);
}

/** Authenticated caller, passed into use cases by driving adapters. */
export interface Principal {
  readonly userId: string;
  readonly role: Role;
}

export function requireRole(principal: Principal, role: Role): void {
  requireAnyRole(principal, role);
}

export function requireAnyRole(principal: Principal, ...roles: Role[]): void {
  if (!roles.includes(principal.role)) {
    throw forbiddenError('forbidden', `This action requires one of the roles: ${roles.join(', ')}`);
  }
}
