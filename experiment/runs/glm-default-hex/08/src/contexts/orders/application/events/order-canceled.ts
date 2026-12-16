import { DomainEvent } from '../../../../shared/domain/events';
import { Currency, MinorUnits } from '../../../../shared/domain/money';

/**
 * Integration contract of the orders context: published after a successful
 * cancellation. Other contexts (e.g. notifications) subscribe by this event
 * name and read the payload — they never import orders internals.
 */

export const ORDER_CANCELED_EVENT = 'orders.order-canceled';

export type OrderCanceledPayload = {
  orderId: string;
  userId: string;
  /** The order's (and thus the refund's) currency. */
  currency: Currency;
  totalMinor: MinorUnits;
  /** Refunded amount in the order currency, or null if the order was unpaid. */
  refundMinor: MinorUnits | null;
  /** Cancellation reason, provided by whoever canceled the order. */
  reason: string;
};

export class OrderCanceledEvent implements DomainEvent {
  readonly name = ORDER_CANCELED_EVENT;
  readonly occurredAt: Date;

  constructor(public readonly payload: OrderCanceledPayload) {
    this.occurredAt = new Date();
  }
}
