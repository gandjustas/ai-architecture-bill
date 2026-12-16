import type { IntegrationEvent } from '../../shared/application/ports';
import type { Currency } from '../../shared/domain/Currency';

/**
 * Публикуемые контекстом orders интеграционные события.
 * Суммы — в минимальных единицах валюты заказа (копейки, центы); валюта указана явно.
 */

export const ORDER_PLACED = 'orders.OrderPlaced' as const;
export const ORDER_CANCELLED = 'orders.OrderCancelled' as const;
export const ORDER_PAID = 'orders.OrderPaid' as const;
export const ORDER_ASSEMBLY_STARTED = 'orders.OrderAssemblyStarted' as const;
export const ORDER_DELIVERED = 'orders.OrderDelivered' as const;

export interface OrderLineContract {
  readonly productId: string;
  readonly quantity: number;
}

/** Во всех событиях totalMinor — сумма заказа после скидки (её оплачивают и возвращают). */
export interface OrderPlaced extends IntegrationEvent {
  readonly type: typeof ORDER_PLACED;
  readonly orderId: string;
  readonly customerId: string;
  /** Сумма позиций до скидки. */
  readonly subtotalMinor: number;
  readonly discountMinor: number;
  readonly totalMinor: number;
  readonly currency: Currency;
  readonly items: readonly OrderLineContract[];
}

/**
 * Заказ отменён (до начала сборки), остатки уже возвращены на склад.
 * refundMinor не null, если заказ был оплачен: деньги нужно вернуть покупателю в валюте заказа.
 * Обработчики выполняются в транзакции отмены: если возврат денег не удался,
 * отмена откатывается целиком.
 */
export interface OrderCancelled extends IntegrationEvent {
  readonly type: typeof ORDER_CANCELLED;
  readonly orderId: string;
  readonly customerId: string;
  readonly totalMinor: number;
  readonly currency: Currency;
  readonly refundMinor: number | null;
  readonly cancelledBy: 'customer' | 'admin';
  /** Причина отмены, указанная отменяющим; передаётся в возврат и в уведомление покупателю. */
  readonly reason: string;
  readonly items: readonly OrderLineContract[];
}

/** Началась сборка заказа: с этого момента его нельзя отменить. */
export interface OrderAssemblyStarted extends IntegrationEvent {
  readonly type: typeof ORDER_ASSEMBLY_STARTED;
  readonly orderId: string;
  readonly customerId: string;
}

export interface OrderPaid extends IntegrationEvent {
  readonly type: typeof ORDER_PAID;
  readonly orderId: string;
  readonly customerId: string;
  readonly paymentId: string;
  readonly totalMinor: number;
  readonly currency: Currency;
}

export interface OrderDelivered extends IntegrationEvent {
  readonly type: typeof ORDER_DELIVERED;
  readonly orderId: string;
  readonly customerId: string;
}
