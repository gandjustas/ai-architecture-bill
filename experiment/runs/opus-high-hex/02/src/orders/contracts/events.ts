import type { IntegrationEvent } from '../../shared/application/ports';

/** Публикуемые контекстом orders интеграционные события. */

export const ORDER_PLACED = 'orders.OrderPlaced' as const;
export const ORDER_CANCELLED = 'orders.OrderCancelled' as const;
export const ORDER_PAID = 'orders.OrderPaid' as const;
export const ORDER_DELIVERED = 'orders.OrderDelivered' as const;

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

/**
 * Заказ отменён, остатки уже возвращены на склад.
 * refundKopecks не null, если заказ был оплачен: деньги нужно вернуть покупателю.
 * Обработчики выполняются в транзакции отмены: если возврат денег не удался,
 * отмена откатывается целиком.
 */
export interface OrderCancelled extends IntegrationEvent {
  readonly type: typeof ORDER_CANCELLED;
  readonly orderId: string;
  readonly customerId: string;
  readonly totalKopecks: number;
  readonly refundKopecks: number | null;
  readonly cancelledBy: 'customer' | 'admin';
  readonly items: readonly OrderLineContract[];
}

export interface OrderPaid extends IntegrationEvent {
  readonly type: typeof ORDER_PAID;
  readonly orderId: string;
  readonly customerId: string;
  readonly paymentId: string;
  readonly totalKopecks: number;
}

export interface OrderDelivered extends IntegrationEvent {
  readonly type: typeof ORDER_DELIVERED;
  readonly orderId: string;
  readonly customerId: string;
}
