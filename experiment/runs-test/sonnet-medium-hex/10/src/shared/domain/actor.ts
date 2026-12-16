import { forbidden } from './errors';

export type Role = 'customer' | 'manager' | 'support' | 'admin';
export const ROLES: readonly Role[] = ['customer', 'manager', 'support', 'admin'];

/** Authenticated caller, passed into use cases. */
export interface Actor {
  userId: string;
  role: Role;
  /** Region of the staff member (null for customers / unassigned users). */
  region: string | null;
}

const sameRegion = (a: Actor, region: string | null) => a.region !== null && region !== null && a.region === region;

export function requireAdmin(actor: Actor): void {
  if (actor.role !== 'admin') throw forbidden('Administrator role required');
}

/**
 * Permission matrix (single source of truth, used by every context):
 *  - customer: own orders, own payments
 *  - manager:  sees all orders of their region (read-only), starts assembly in the region
 *  - support:  sees payments of orders of their region, never performs refunds
 *  - admin:    sees, cancels and delivers orders of their region; sees all payments
 * Everyone can always see their own orders / payments.
 */
export const can = {
  viewOrder: (a: Actor, o: { userId: string; region: string | null }) =>
    o.userId === a.userId || ((a.role === 'admin' || a.role === 'manager') && sameRegion(a, o.region)),
  cancelOrder: (a: Actor, o: { userId: string; region: string | null }) =>
    o.userId === a.userId || (a.role === 'admin' && sameRegion(a, o.region)),
  /** Role gate for staff-only order operations; the region is checked separately through viewOrder. */
  startAssemblyRole: (a: Actor) => a.role === 'admin' || a.role === 'manager',
  /** Partial refunds (returning some items without cancelling) are done by managers and administrators of the region. */
  partialRefundRole: (a: Actor) => a.role === 'admin' || a.role === 'manager',
  viewPayment: (a: Actor, p: { userId: string; region: string | null }) =>
    p.userId === a.userId || a.role === 'admin' || (a.role === 'support' && sameRegion(a, p.region)),
  /** A refund is a consequence of cancelling an order with payments; support staff may never trigger one. */
  refund: (a: Actor) => a.role !== 'support'
};
