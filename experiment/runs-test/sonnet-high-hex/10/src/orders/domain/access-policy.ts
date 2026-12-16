import { Principal, Role } from '../../shared/kernel/principal';
import { sameRegion } from '../../shared/kernel/region';

/** What the policy needs to know about an order. */
interface OrderAccess {
  isOwnedBy(userId: string): boolean;
  readonly deliveryRegion: string | null;
}

/**
 * Who may do what with orders.
 * - Customers work with their own orders only, wherever they are delivered.
 * - Managers and administrators work with the orders delivered to their own region only; an order
 *   of another region (or without a region) does not exist for them.
 * - Support works with payments, not orders.
 */

/** Roles that are tied to a region. */
export function isRegionalStaff(role: Role): boolean {
  return role === 'admin' || role === 'manager';
}

/** Roles allowed to look at orders at all. */
export function canViewOrders(role: Role): boolean {
  return role === 'customer' || isRegionalStaff(role);
}

export function canViewOrder(principal: Principal, order: OrderAccess): boolean {
  if (principal.role === 'customer') {
    return order.isOwnedBy(principal.userId);
  }
  return isRegionalStaff(principal.role) && sameRegion(order.deliveryRegion, principal.region);
}

/** Roles allowed to cancel orders at all: customers their own, administrators those of their region. */
export function canCancelOrders(role: Role): boolean {
  return role === 'customer' || role === 'admin';
}

export function canCancelOrder(principal: Principal, order: OrderAccess): boolean {
  if (principal.role === 'customer') {
    return order.isOwnedBy(principal.userId);
  }
  return principal.role === 'admin' && sameRegion(order.deliveryRegion, principal.region);
}

/** Managers and administrators return money for items of the orders of their region. */
export function canRefundOrders(role: Role): boolean {
  return isRegionalStaff(role);
}

export function canRefundOrder(principal: Principal, order: OrderAccess): boolean {
  return isRegionalStaff(principal.role) && sameRegion(order.deliveryRegion, principal.region);
}

/** Administrators run the orders (assembly, delivery) of their own region. */
export function canManageOrder(principal: Principal, order: OrderAccess): boolean {
  return principal.role === 'admin' && sameRegion(order.deliveryRegion, principal.region);
}
