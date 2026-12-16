/**
 * Public API of the orders bounded context: the integration events it publishes.
 * Other contexts may import only from this file (and only through their own adapters).
 */

export const ORDER_CANCELLED = 'orders.order-cancelled' as const;

/** Published after an order was cancelled (and, if it had been paid, refunded). */
export interface OrderCancelledEvent {
  readonly type: typeof ORDER_CANCELLED;
  readonly orderId: string;
  readonly userId: string;
  readonly totalKopecks: number;
  readonly currency: 'RUB' | 'USD' | 'EUR';
  /** Why the order was cancelled, as stated by whoever cancelled it. */
  readonly reason: string;
  /** One entry per payment that was returned (the order may have been paid in parts, by different methods); empty if nothing had been paid. */
  readonly refunds: readonly {
    readonly refundId: string;
    readonly amountKopecks: number;
    readonly currency: 'RUB' | 'USD' | 'EUR';
    readonly method: 'card' | 'paypal';
  }[];
}
