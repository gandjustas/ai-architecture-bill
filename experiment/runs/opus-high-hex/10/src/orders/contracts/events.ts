import type { IntegrationEvent } from '../../shared/application/ports';
import type { Currency } from '../../shared/domain/Currency';

/**
 * Публикуемые контекстом orders интеграционные события.
 * Суммы — в минимальных единицах валюты заказа (копейки, центы); валюта указана явно.
 */

export const ORDER_PLACED = 'orders.OrderPlaced' as const;
export const ORDER_CANCELLED = 'orders.OrderCancelled' as const;
export const ORDER_PAYMENT_RECEIVED = 'orders.OrderPaymentReceived' as const;
export const ORDER_PAID = 'orders.OrderPaid' as const;
export const ORDER_ASSEMBLY_STARTED = 'orders.OrderAssemblyStarted' as const;
export const ORDER_DELIVERED = 'orders.OrderDelivered' as const;
export const ORDER_ITEMS_RETURNED = 'orders.OrderItemsReturned' as const;

export interface OrderLineContract {
  readonly productId: string;
  readonly quantity: number;
}

/** Во всех событиях totalMinor — сумма заказа после скидки (её оплачивают и возвращают). */
export interface OrderPlaced extends IntegrationEvent {
  readonly type: typeof ORDER_PLACED;
  readonly orderId: string;
  readonly customerId: string;
  /** Регион доставки из адреса, указанного при оформлении (код ISO 3166-2). */
  readonly deliveryRegion: string;
  /** Сумма позиций до скидки. */
  readonly subtotalMinor: number;
  readonly discountMinor: number;
  readonly totalMinor: number;
  readonly currency: Currency;
  readonly items: readonly OrderLineContract[];
}

/**
 * Сотрудник вернул часть позиций оплаченного заказа, не отменяя его; позиции уже возвращены на склад.
 * refundMinor — сумма к возврату покупателю с учётом скидки заказа (может быть 0); контекст payments
 * распределяет её по успешным платежам заказа. returnId — ключ идемпотентности возврата.
 * Обработчики выполняются в транзакции возврата: если деньги вернуть не удалось, возврат откатывается.
 */
export interface OrderItemsReturned extends IntegrationEvent {
  readonly type: typeof ORDER_ITEMS_RETURNED;
  readonly orderId: string;
  readonly customerId: string;
  readonly returnId: string;
  readonly items: readonly OrderLineContract[];
  readonly refundMinor: number;
  readonly currency: Currency;
  /** Причина возврата; передаётся провайдеру платежей. */
  readonly reason: string;
}

/**
 * Заказ отменён (до начала сборки), невозвращённые позиции уже возвращены на склад.
 * refundMinor не null, если по заказу поступали деньги (оплачен полностью или частично) и ещё не всё
 * возвращено по возвратам позиций: остаток нужно вернуть покупателю в валюте заказа.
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
  /** 'admin' — сотрудник магазина региона доставки (менеджер или администратор). */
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

/** Платёж (полный или частичный) засчитан в оплату заказа. */
export interface OrderPaymentReceived extends IntegrationEvent {
  readonly type: typeof ORDER_PAYMENT_RECEIVED;
  readonly orderId: string;
  readonly customerId: string;
  readonly paymentId: string;
  readonly amountMinor: number;
  /** Всего оплачено с учётом этого платежа. */
  readonly paidMinor: number;
  /** Осталось оплатить; 0 — заказ оплачен полностью (следом публикуется OrderPaid). */
  readonly outstandingMinor: number;
  readonly currency: Currency;
}

/** Заказ оплачен полностью: сумма успешных платежей равна сумме заказа. */
export interface OrderPaid extends IntegrationEvent {
  readonly type: typeof ORDER_PAID;
  readonly orderId: string;
  readonly customerId: string;
  /** Все платежи, которыми оплачен заказ. */
  readonly paymentIds: readonly string[];
  readonly totalMinor: number;
  readonly currency: Currency;
}

export interface OrderDelivered extends IntegrationEvent {
  readonly type: typeof ORDER_DELIVERED;
  readonly orderId: string;
  readonly customerId: string;
}
