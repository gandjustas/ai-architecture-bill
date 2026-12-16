import type { RequestHandler } from 'express';
import { forbidden, unauthorized } from './errors';

/**
 * Role-based access control, scoped by region. Code never checks a role name directly: it
 * asks whether the user has a permission, and this table is the one place that says which
 * role has which.
 *
 * Every authenticated user, whatever the role, can shop: keep a cart, place orders, and
 * see, pay and cancel their own orders, wherever they are delivered. The order permissions
 * below are about other people's orders and apply only to orders whose delivery region is
 * the user's own region (see canInRegion); a staff member without a region handles no orders.
 */
export const ROLES = ['customer', 'manager', 'support', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  /** See orders delivered to the user's region (list and details: items, status, totals). */
  'orders:read:region',
  /** Cancel orders delivered to the user's region. */
  'orders:cancel:region',
  /** Mark that warehouse assembly of an order of the user's region has started. */
  'orders:assemble',
  /** Mark paid orders of the user's region as delivered. */
  'orders:deliver',
  /** See payment attempts and refunds of orders delivered to the user's region. */
  'payments:read:region',
  /** Give money back for someone else's order (cancelling it). */
  'refunds:create',
  /** Create and edit products (all regions). */
  'products:manage',
  /** List users and change their roles and regions (all regions). */
  'users:manage',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

/** Permissions that only ever apply within the user's own region. */
export const REGIONAL_PERMISSIONS: readonly Permission[] = [
  'orders:read:region',
  'orders:cancel:region',
  'orders:assemble',
  'orders:deliver',
  'payments:read:region',
  'refunds:create',
];

const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  customer: [],
  manager: ['orders:read:region', 'orders:cancel:region', 'refunds:create'],
  support: ['payments:read:region'],
  admin: PERMISSIONS,
};

export function permissionsOf(role: Role): readonly Permission[] {
  return ROLE_PERMISSIONS[role];
}

/** Whether the role has the permission at all (for regional ones: in some region). */
export function can(user: { role: Role }, permission: Permission): boolean {
  return ROLE_PERMISSIONS[user.role].includes(permission);
}

/**
 * Whether the user may use the permission on something in `region` (an order's delivery
 * region). Requires the permission and a region of the user's own equal to it.
 */
export function canInRegion(
  user: { role: Role; region: string | null },
  permission: Permission,
  region: string | null,
): boolean {
  return can(user, permission) && user.region !== null && region !== null && user.region === region;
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
