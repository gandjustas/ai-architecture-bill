/**
 * Role-based access control. Code checks permissions, never role names, so the
 * role -> permission table below is the single place that defines who may do what.
 */

export const ROLES = ['customer', 'manager', 'support', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  'catalog:manage', //       create/edit/withdraw products, see withdrawn ones
  'cart:use', //             cart and checkout
  'orders:read:own',
  'orders:read:any',
  'orders:pay:own',
  'orders:cancel:own',
  'orders:cancel:any',
  'orders:assemble', //      mark that assembly has started (ends the cancellation window)
  'orders:deliver',
  'payments:read:any', //    payment and refund records of any order
  'refunds:create', //       needed in addition to a cancel permission to cancel a paid order
  'users:manage', //         list users, assign roles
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
  // Sees every order (including its payments), changes nothing.
  manager: new Set<Permission>(['orders:read:any', 'payments:read:any']),
  // Sees payments and refunds, but not order contents, and cannot refund.
  support: new Set<Permission>(['payments:read:any']),
  // Everything, including cancelling (and thereby refunding) any order.
  admin: new Set<Permission>(PERMISSIONS),
};

export function hasPermission(user: { role: Role } | undefined, permission: Permission): boolean {
  return !!user && ROLE_PERMISSIONS[user.role].has(permission);
}

export function permissionsOf(role: Role): Permission[] {
  return PERMISSIONS.filter((p) => ROLE_PERMISSIONS[role].has(p));
}
