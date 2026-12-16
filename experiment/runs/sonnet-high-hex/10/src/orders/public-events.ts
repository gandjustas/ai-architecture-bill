/**
 * Опубликованные события контекста orders. На них подписываются payments (возврат денег)
 * и notifications (уведомление покупателя). Другие контексты могут импортировать из orders только этот файл
 * и public-api.ts.
 */
import { Currency } from '../shared/kernel/money';
import { DomainEvent } from '../shared/kernel/ports';

export const ORDER_REFUND_REQUESTED = 'orders.order-refund-requested' as const;
export const ORDER_CANCELLED = 'orders.order-cancelled' as const;
export const ORDER_ITEMS_REFUND_REQUESTED = 'orders.order-items-refund-requested' as const;

/**
 * Менеджер/администратор вернул деньги за часть позиций заказа (заказ не отменяется): payments должен вернуть
 * amountKopecks, распределив сумму по успешным платежам заказа (каждый возврат - тем же провайдером, что и платёж).
 * Результат orders узнаёт из payments.items-refund-succeeded / payments.items-refund-failed.
 */
export interface OrderItemsRefundRequested extends DomainEvent {
  readonly type: typeof ORDER_ITEMS_REFUND_REQUESTED;
  readonly orderId: string;
  /** Идентификатор возврата за позиции (в контексте orders); возвращается в результате. */
  readonly itemRefundId: string;
  readonly customerId: string;
  /** Сколько денег нужно вернуть: стоимость позиций с учётом скидки заказа, за вычетом уже возвращённого ранее. */
  readonly amountKopecks: number;
  readonly currency: Currency;
  /** Причина возврата, которую указал оформивший его сотрудник. */
  readonly reason: string;
}

/** Покупатель отменяет оплаченный заказ: нужно вернуть деньги тем же способом, которым платили. */
export interface OrderRefundRequested extends DomainEvent {
  readonly type: typeof ORDER_REFUND_REQUESTED;
  readonly orderId: string;
  readonly customerId: string;
  readonly amountKopecks: number;
  /** Валюта заказа: возврат делается в ней. */
  readonly currency: Currency;
  /** Причина отмены, которую указал отменяющий. */
  readonly reason: string;
}

/** Заказ окончательно отменён (для оплаченного - после успешного возврата). */
export interface OrderCancelled extends DomainEvent {
  readonly type: typeof ORDER_CANCELLED;
  readonly orderId: string;
  readonly customerId: string;
  readonly currency: Currency;
  /** Сумма, возвращённая покупателю, в минимальных единицах валюты заказа; 0 - заказ не был оплачен. */
  readonly refundedKopecks: number;
  /** Причина отмены, которую указал отменяющий. */
  readonly reason: string;
}
