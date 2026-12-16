import { IntegrationEvent } from '../../shared/application/events';

/** Published events of the orders context. */
export interface OrderCancelledEvent extends IntegrationEvent {
  type: 'orders.order_cancelled';
  orderId: string;
  customerId: string;
  totalKopecks: number;
  currency: string;
  /** Reason given by whoever cancelled the order. */
  reason: string;
  /** Present when the order had been paid and the money was returned. */
  refund: { refundId: string; method: string; amountKopecks: number; currency: string; reason: string } | null;
}

export const ORDER_CANCELLED = 'orders.order_cancelled' as const;
