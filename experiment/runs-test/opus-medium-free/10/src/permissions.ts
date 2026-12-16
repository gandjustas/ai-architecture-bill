/**
 * Role-based access control. Routes and services check permissions, never role
 * names, so changing what a role may do is a one-line change here.
 */
export const ROLES = ['customer', 'manager', 'support', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export type Permission =
  /** Shop as a buyer: cart, checkout, pay for own orders, cancel own orders. */
  | 'shop'
  /** See every order (not just one's own). */
  | 'orders:read:any'
  /** Cancel any order, including refunding a paid one. */
  | 'orders:cancel:any'
  /** Mark orders as delivered. */
  | 'orders:deliver'
  /** Mark that assembly (picking/packing) of an order has started. */
  | 'orders:assemble'
  /** Refund some items of a paid/delivered order without cancelling it (partial refund). */
  | 'orders:refund'
  /** See payments and refunds of any order. */
  | 'payments:read'
  /** Create and edit catalog products. */
  | 'products:manage'
  /** List users and change their roles. */
  | 'users:manage';

const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  customer: ['shop'],
  // Managers see orders (of their region) and may refund some items, but cannot cancel others' orders.
  manager: ['orders:read:any', 'orders:refund'],
  // Support sees payments but cannot refund (no cancel permission).
  support: ['payments:read'],
  admin: [
    'orders:read:any',
    'orders:cancel:any',
    'orders:refund',
    'orders:deliver',
    'orders:assemble',
    'payments:read',
    'products:manage',
    'users:manage',
  ],
};

export function isRole(v: unknown): v is Role {
  return typeof v === 'string' && (ROLES as readonly string[]).includes(v);
}

export function can(user: { role: Role }, permission: Permission): boolean {
  return ROLE_PERMISSIONS[user.role]?.includes(permission) ?? false;
}

/**
 * Staff permissions on orders and payments (orders:read:any, orders:cancel:any,
 * orders:refund, orders:deliver, orders:assemble, payments:read) are scoped to the staff member's
 * region: they apply only to orders whose shipping region equals the user's region.
 * A staff member without a region gets nothing; orders without a region are out of every scope.
 */
export function canInRegion(
  user: { role: Role; region: string | null },
  permission: Permission,
  orderRegion: string | null,
): boolean {
  return can(user, permission) && user.region !== null && orderRegion !== null && user.region === orderRegion;
}

export function permissionsOf(role: Role): Permission[] {
  return [...ROLE_PERMISSIONS[role]];
}
