import type { IntegrationEvent } from '../../shared/application/ports';
import type { Currency } from '../../shared/domain/Currency';

/**
 * Публикуемые контекстом payments интеграционные события.
 * Суммы — в минимальных единицах валюты платежа (= валюты заказа).
 */

export const PAYMENT_SUCCEEDED = 'payments.PaymentSucceeded' as const;
export const PAYMENT_REFUNDED = 'payments.PaymentRefunded' as const;

export interface PaymentSucceeded extends IntegrationEvent {
  readonly type: typeof PAYMENT_SUCCEEDED;
  readonly paymentId: string;
  readonly orderId: string;
  readonly amountMinor: number;
  readonly currency: Currency;
  readonly method: 'card' | 'paypal';
}

/** Провайдер вернул покупателю часть или всю сумму платежа (по одному событию на каждый затронутый платёж). */
export interface PaymentRefunded extends IntegrationEvent {
  readonly type: typeof PAYMENT_REFUNDED;
  readonly paymentId: string;
  readonly orderId: string;
  readonly customerId: string;
  /** Операция заказа: returnId возврата позиций или отмена заказа. */
  readonly operationId: string;
  /** Возвращено этим возвратом. */
  readonly amountMinor: number;
  /** Всего возвращено по платежу с учётом этого возврата. */
  readonly refundedMinor: number;
  readonly currency: Currency;
  readonly method: 'card' | 'paypal';
  readonly refundId: string;
  /** Причина отмены заказа или возврата позиций. */
  readonly reason: string;
}
