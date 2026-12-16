import type { RequestHandler } from 'express';
import { forbidden, unauthorized } from './errors';

/**
 * Role-based access control. Code never checks a role name directly: it asks whether the
 * user has a permission, and this table is the one place that says which role has which.
 *
 * Every authenticated user, whatever the role, can shop: keep a cart, place orders, and
 * see, pay and cancel their own orders. The permissions below are about other people's data.
 */
export const ROLES = ['customer', 'manager', 'support', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  /** See every order (list and details: items, status, totals). */
  'orders:read:any',
  /** Cancel any customer's order. */
  'orders:cancel:any',
  /** Mark that warehouse assembly of an order has started. */
  'orders:assemble',
  /** Mark paid orders as delivered. */
  'orders:deliver',
  /** See payment attempts and refunds of every order. */
  'payments:read:any',
  /** Give money back for someone else's paid order (cancelling it). */
  'refunds:create',
  /** Create and edit products. */
  'products:manage',
  /** List users and change their roles. */
  'users:manage',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  customer: [],
  manager: ['orders:read:any'],
  support: ['payments:read:any'],
  admin: PERMISSIONS,
};

export function permissionsOf(role: Role): readonly Permission[] {
  return ROLE_PERMISSIONS[role];
}

export function can(user: { role: Role }, permission: Permission): boolean {
  return ROLE_PERMISSIONS[user.role].includes(permission);
}

/** Middleware: the authenticated user must have the permission (403 otherwise). */
export function requirePermission(permission: Permission): RequestHandler {
  return (req, _res, next) => {
    if (!req.user) throw unauthorized();
    if (!can(req.user, permission)) {
      throw forbidden(`Permission ${permission} required`);
    }
    next();
  };
}
