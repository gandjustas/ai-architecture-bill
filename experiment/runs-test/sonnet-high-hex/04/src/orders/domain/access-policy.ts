import { Role } from '../../shared/kernel/principal';

/** Who may do what with orders. Customers always work with their own orders only. */

/** Administrators and managers see every customer's orders. */
export function canViewAllOrders(role: Role): boolean {
  return role === 'admin' || role === 'manager';
}

/** Only administrators may cancel orders of other people. */
export function canCancelAnyOrder(role: Role): boolean {
  return role === 'admin';
}

/** Roles allowed to look at orders at all (support works with payments, not orders). */
export function canViewOrders(role: Role): boolean {
  return role === 'customer' || canViewAllOrders(role);
}

/** Roles allowed to cancel orders: customers their own, administrators any. */
export function canCancelOrders(role: Role): boolean {
  return role === 'customer' || canCancelAnyOrder(role);
}
