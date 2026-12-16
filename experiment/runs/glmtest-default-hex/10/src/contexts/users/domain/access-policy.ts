import { Region } from '../../../shared/regions';
import { Actor } from './user';

/**
 * Central authorization policy: maps roles to capabilities. Pure domain
 * logic, no I/O. Use cases and the HTTP layer ask the policy instead of
 * hard-coding role checks.
 *
 * Role matrix (staff powers are scoped to the actor's region):
 * - customer: own orders only;
 * - manager: sees and reads orders of their own region (read-only);
 * - support: sees payments/refunds of orders of their own region, cannot
 *   cancel orders and therefore cannot trigger refunds;
 * - admin: everything within their region, including cancelling any
 *   not-yet-cancelled order of that region; catalog management is global.
 */
export class AccessPolicy {
  /** Manager and administrator list orders (scoped to their region). */
  canListAllOrders(actor: Actor): boolean {
    return actor.role === 'manager' || actor.role === 'admin';
  }

  /** Read a single order: the owner, or staff from the order's region. */
  canReadOrder(actor: Actor, orderUserId: string, orderRegion: Region): boolean {
    return (
      actor.userId === orderUserId ||
      (this.canListAllOrders(actor) && actor.region === orderRegion)
    );
  }

  /** Initiate a cancellation: the owner, or an admin from the order's region. */
  canInitiateCancel(actor: Actor, orderUserId: string, orderRegion: Region): boolean {
    return (
      actor.userId === orderUserId ||
      (actor.role === 'admin' && actor.region === orderRegion)
    );
  }

  /** Support and admin may view payments of orders in their own region. */
  canViewAnyPayment(actor: Actor, orderRegion: Region): boolean {
    return (
      (actor.role === 'support' || actor.role === 'admin') &&
      actor.region === orderRegion
    );
  }

  /** Pay an order: the owner, or an admin from the order's region. */
  canPayOrder(actor: Actor, orderUserId: string, orderRegion: Region): boolean {
    return (
      actor.userId === orderUserId ||
      (actor.role === 'admin' && actor.region === orderRegion)
    );
  }

  /** Fulfillment operations (assembly, delivery): admin of the order's region. */
  canFulfillOrder(actor: Actor, orderRegion: Region): boolean {
    return actor.role === 'admin' && actor.region === orderRegion;
  }

  /** Partial item refunds: manager or admin of the order's region. */
  canRefundOrderItems(actor: Actor, orderRegion: Region): boolean {
    return (
      (actor.role === 'manager' || actor.role === 'admin') &&
      actor.region === orderRegion
    );
  }

  /** Catalog management: administrator (the catalog is not region-scoped). */
  canAdminister(actor: Actor): boolean {
    return actor.role === 'admin';
  }
}
