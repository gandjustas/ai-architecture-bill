import { Actor } from './user';

/**
 * Central authorization policy: maps roles to capabilities. Pure domain
 * logic, no I/O. Use cases and the HTTP layer ask the policy instead of
 * hard-coding role checks.
 *
 * Role matrix:
 * - customer: own orders only;
 * - manager: sees all orders (read-only);
 * - support: sees payments/refunds of any order, but cannot cancel orders
 *   and therefore cannot trigger refunds;
 * - admin: everything, including cancelling any not-yet-cancelled order
 *   (even a delivered one, with a refund).
 */
export class AccessPolicy {
  /** Manager and administrator see all orders; others only their own. */
  canListAllOrders(actor: Actor): boolean {
    return actor.role === 'manager' || actor.role === 'admin';
  }

  /** Read a single order: the owner, a manager or an administrator. */
  canReadOrder(actor: Actor, orderUserId: string): boolean {
    return actor.userId === orderUserId || this.canListAllOrders(actor);
  }

  /** Initiate a cancellation: the owner or an administrator. */
  canInitiateCancel(actor: Actor, orderUserId: string): boolean {
    return actor.role === 'admin' || actor.userId === orderUserId;
  }

  /** Only an administrator may cancel delivered orders. */
  canForceCancel(actor: Actor): boolean {
    return actor.role === 'admin';
  }

  /** Support and administrator may view payments/refunds of any order. */
  canViewAnyPayment(actor: Actor): boolean {
    return actor.role === 'support' || actor.role === 'admin';
  }

  /** Pay an order: the owner or an administrator. */
  canPayOrder(actor: Actor, orderUserId: string): boolean {
    return actor.role === 'admin' || actor.userId === orderUserId;
  }

  /** Catalog management and marking delivery: administrator only. */
  canAdminister(actor: Actor): boolean {
    return actor.role === 'admin';
  }
}
