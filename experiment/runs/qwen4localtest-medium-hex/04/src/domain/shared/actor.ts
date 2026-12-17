/**
 * Shared domain primitives: actor (who performs an action) and roles.
 * Pure domain code: no Express, no PostgreSQL, no external libraries.
 */

export type Role = 'buyer' | 'admin' | 'manager' | 'support';

export const ROLES: readonly Role[] = ['buyer', 'admin', 'manager', 'support'];

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value);
}

export interface Actor {
  id: string;
  role: Role;
}

/** Strict administrator check (cancel any order, deliver, manage catalog). */
export function isAdmin(actor: Actor): boolean {
  return actor.role === 'admin';
}

/**
 * Administrators and managers see all orders; buyers see only their own.
 * Support sees only their own orders and has no order-management rights.
 */
export function canViewAllOrders(actor: Actor): boolean {
  return actor.role === 'admin' || actor.role === 'manager';
}

/** Only support staff and administrators may inspect payments. */
export function canViewPayments(actor: Actor): boolean {
  return actor.role === 'support' || actor.role === 'admin';
}