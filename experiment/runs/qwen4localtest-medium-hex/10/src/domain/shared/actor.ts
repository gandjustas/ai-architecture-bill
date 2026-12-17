/**
 * Shared domain primitives: actor (who performs an action) and roles.
 * Pure domain code: no Express, no PostgreSQL, no external libraries.
 */

export type Role = 'buyer' | 'admin' | 'manager' | 'support';

export const ROLES: readonly Role[] = ['buyer', 'admin', 'manager', 'support'];

/** Region used when no explicit region is provided. */
export const DEFAULT_REGION = 'DEFAULT';

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value);
}

export interface Actor {
  id: string;
  role: Role;
  /** Region of the authenticated user (staff data scoping). */
  region: string;
}

/** Strict administrator check (cancel any order, deliver, manage catalog). */
export function isAdmin(actor: Actor): boolean {
  return actor.role === 'admin';
}

/**
 * Administrators and managers see all orders of their region; buyers see
 * only their own orders. Support sees only their own orders and has no
 * order-management rights.
 */
export function canViewAllOrders(actor: Actor): boolean {
  return actor.role === 'admin' || actor.role === 'manager';
}

/** Whether the actor operates in the given region. */
export function isSameRegion(actor: Actor, region: string): boolean {
  return actor.region === region;
}

/** Only support staff and administrators may inspect payments. */
export function canViewPayments(actor: Actor): boolean {
  return actor.role === 'support' || actor.role === 'admin';
}