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

export interface PaymentRefunded extends IntegrationEvent {
  readonly type: typeof PAYMENT_REFUNDED;
  readonly paymentId: string;
  readonly orderId: string;
  readonly customerId: string;
  readonly amountMinor: number;
  readonly currency: Currency;
  readonly method: 'card' | 'paypal';
  readonly refundId: string;
  /** Причина отмены заказа, переданная тем, кто отменял. */
  readonly reason: string;
}
