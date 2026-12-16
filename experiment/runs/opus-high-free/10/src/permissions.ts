/**
 * Role-based access control. Code checks permissions, never role names, so the
 * role -> permission table below is the single place that defines who may do what.
 *
 * Staff permissions are regional: `*:region` permissions (and orders:assemble,
 * orders:deliver, users:manage) apply only to orders delivered to — or users in —
 * the staff member's own region (`users.region`). A staff member without a region
 * works with no orders at all. `*:own` permissions apply to the buyer's own orders,
 * wherever they are delivered.
 */

export const ROLES = ['customer', 'manager', 'support', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  'catalog:manage', //       create/edit/withdraw products, see withdrawn ones (not regional)
  'cart:use', //             cart and checkout
  'orders:read:own',
  'orders:read:region', //   orders delivered to the actor's region
  'orders:pay:own',
  'orders:cancel:own',
  'orders:cancel:region', // cancel orders delivered to the actor's region
  'orders:return:region', // refund part of the items of a paid order of the actor's region, without cancelling it
  'orders:assemble', //      mark that assembly has started (ends the cancellation window); own region
  'orders:deliver', //       own region
  'payments:read:region', // payment and refund records of orders delivered to the actor's region
  'refunds:create', //       needed in addition to a cancel/return permission whenever money is refunded
  'users:manage', //         list users, assign roles and regions; users of the own region or without one
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const ROLE_PERMISSIONS: Record<Role, ReadonlySet<Permission>> = {
  // A shopper: everything only on their own orders. Cancelling their own paid order refunds it.
  customer: new Set<Permission>([
    'cart:use',
    'orders:read:own',
    'orders:pay:own',
    'orders:cancel:own',
    'refunds:create',
  ]),
  // Sees the orders of their region (including payments), may cancel them (which refunds
  // whatever was paid) and refund part of their items.
  manager: new Set<Permission>([
    'orders:read:region',
    'orders:cancel:region',
    'orders:return:region',
    'payments:read:region',
    'refunds:create',
  ]),
  // Sees payments and refunds of their region's orders, but not order contents, and cannot refund.
  support: new Set<Permission>(['payments:read:region']),
  // Everything, within their region.
  admin: new Set<Permission>(PERMISSIONS),
};

export function hasPermission(user: { role: Role } | undefined, permission: Permission): boolean {
  return !!user && ROLE_PERMISSIONS[user.role].has(permission);
}

export function permissionsOf(role: Role): Permission[] {
  return PERMISSIONS.filter((p) => ROLE_PERMISSIONS[role].has(p));
}

/** True when `region` is the actor's own region. A user without a region matches nothing. */
export function inOwnRegion(actor: { region: string | null }, region: string | null | undefined): boolean {
  return actor.region !== null && region === actor.region;
}

/** The actor holds a regional permission and the object belongs to their region. */
export function hasRegionalPermission(
  actor: { role: Role; region: string | null } | undefined,
  permission: Permission,
  region: string | null | undefined,
): boolean {
  return !!actor && hasPermission(actor, permission) && inOwnRegion(actor, region);
}
