import { Principal, Role } from '../../shared/kernel/principal';
import { sameRegion } from '../../shared/kernel/region';

/**
 * Payments (and their refunds) are visible to administrators and to support.
 * Nobody gets a direct "refund" action here: money is returned only as part of
 * cancelling an order, which is up to the order's owner or an administrator.
 */
export function canViewPayments(role: Role): boolean {
  return role === 'admin' || role === 'support';
}

/**
 * Administrators see every payment; support sees only the payments of orders delivered to
 * their own region (a payment without a known region is invisible to them).
 */
export function canViewPayment(principal: Principal, payment: { readonly region: string | null }): boolean {
  if (principal.role === 'admin') {
    return true;
  }
  return principal.role === 'support' && sameRegion(payment.region, principal.region);
}
