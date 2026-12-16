import type { IntegrationEvent } from '../../shared/application/ports';

/** Публикуемые контекстом orders интеграционные события. */

export const ORDER_PLACED = 'orders.OrderPlaced' as const;
export const ORDER_CANCELLED = 'orders.OrderCancelled' as const;
export const ORDER_PAID = 'orders.OrderPaid' as const;

export interface OrderLineContract {
  readonly productId: string;
  readonly quantity: number;
}

export interface OrderPlaced extends IntegrationEvent {
  readonly type: typeof ORDER_PLACED;
  readonly orderId: string;
  readonly customerId: string;
  readonly totalKopecks: number;
  readonly items: readonly OrderLineContract[];
}

export interface OrderCancelled extends IntegrationEvent {
  readonly type: typeof ORDER_CANCELLED;
  readonly orderId: string;
  readonly customerId: string;
  readonly items: readonly OrderLineContract[];
}

export interface OrderPaid extends IntegrationEvent {
  readonly type: typeof ORDER_PAID;
  readonly orderId: string;
  readonly customerId: string;
  readonly paymentId: string;
  readonly totalKopecks: number;
}
