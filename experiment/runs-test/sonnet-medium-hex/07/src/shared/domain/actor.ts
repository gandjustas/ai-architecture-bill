import { forbidden } from './errors';

export type Role = 'customer' | 'manager' | 'support' | 'admin';
export const ROLES: readonly Role[] = ['customer', 'manager', 'support', 'admin'];

/** Authenticated caller, passed into use cases. */
export interface Actor {
  userId: string;
  role: Role;
}

export function requireAdmin(actor: Actor): void {
  if (actor.role !== 'admin') throw forbidden('Administrator role required');
}

/**
 * Permission matrix (single source of truth, used by every context):
 *  - customer: own orders, own payments
 *  - manager:  sees all orders (read-only)
 *  - support:  sees all payments, never performs refunds
 *  - admin:    everything, incl. cancelling any order
 * Everyone else is limited to resources they own.
 */
export const can = {
  viewAllOrders: (a: Actor) => a.role === 'admin' || a.role === 'manager',
  cancelAnyOrder: (a: Actor) => a.role === 'admin',
  /** Starting assembly (warehouse stage) is a staff operation. */
  startAssembly: (a: Actor) => a.role === 'admin' || a.role === 'manager',
  viewAllPayments: (a: Actor) => a.role === 'admin' || a.role === 'support',
  /** A refund is a consequence of cancelling a paid order; support staff may never trigger one. */
  refund: (a: Actor) => a.role !== 'support'
};
