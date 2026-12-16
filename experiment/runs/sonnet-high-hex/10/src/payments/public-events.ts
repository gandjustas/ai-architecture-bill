/**
 * Опубликованные события контекста payments. Другие контексты (orders) подписываются на них
 * и могут импортировать из payments только этот файл.
 */
import { Currency } from '../shared/kernel/money';
import { DomainEvent } from '../shared/kernel/ports';

export const PAYMENT_SUCCEEDED = 'payments.payment-succeeded' as const;
export const PAYMENT_FAILED = 'payments.payment-failed' as const;

export const REFUND_SUCCEEDED = 'payments.refund-succeeded' as const;
export const REFUND_FAILED = 'payments.refund-failed' as const;

export const ITEMS_REFUND_SUCCEEDED = 'payments.items-refund-succeeded' as const;
export const ITEMS_REFUND_FAILED = 'payments.items-refund-failed' as const;

/** Деньги за часть позиций заказа возвращены (при необходимости - по нескольким платежам). */
export interface ItemsRefundSucceeded extends DomainEvent {
  readonly type: typeof ITEMS_REFUND_SUCCEEDED;
  readonly orderId: string;
  /** Идентификатор возврата за позиции из orders.order-items-refund-requested. */
  readonly itemRefundId: string;
  /** Сколько денег возвращено. */
  readonly amountKopecks: number;
  readonly currency: Currency;
  /** По скольким платежам распределён возврат. */
  readonly paymentsRefunded: number;
}

/** Деньги за позиции вернуть не удалось (полностью). */
export interface ItemsRefundFailed extends DomainEvent {
  readonly type: typeof ITEMS_REFUND_FAILED;
  readonly orderId: string;
  readonly itemRefundId: string;
  readonly reason: string;
  /** Сколько денег всё же успели вернуть по части платежей до сбоя. */
  readonly refundedKopecks: number;
}

/** Все успешные платежи заказа возвращены. */
export interface RefundSucceeded extends DomainEvent {
  readonly type: typeof REFUND_SUCCEEDED;
  readonly orderId: string;
  /** Сколько всего возвращено по заказу (по всем платежам), в минимальных единицах валюты заказа. */
  readonly amountKopecks: number;
  /** Сколько платежей возвращено. */
  readonly paymentsRefunded: number;
  /** Валюта возврата = валюта исходных платежей и заказа. */
  readonly currency: Currency;
}

/** Хотя бы один платёж вернуть не удалось. */
export interface RefundFailed extends DomainEvent {
  readonly type: typeof REFUND_FAILED;
  readonly orderId: string;
  readonly reason: string;
  /**
   * Сколько денег по заказу всё же вернули в ходе этой попытки (платежи, возврат которых прошёл).
   * Заказ уменьшает на эту сумму оплаченную; остальные платежи вернёт повторная отмена.
   */
  readonly refundedKopecks: number;
}

export interface PaymentSucceeded extends DomainEvent {
  readonly type: typeof PAYMENT_SUCCEEDED;
  readonly paymentId: string;
  readonly orderId: string;
  readonly amountKopecks: number;
  readonly currency: Currency;
}

export interface PaymentFailed extends DomainEvent {
  readonly type: typeof PAYMENT_FAILED;
  readonly paymentId: string;
  readonly orderId: string;
  /** Сумма отклонённого платежа: заказ снимает её с резерва. */
  readonly amountKopecks: number;
  readonly reason: string;
}
