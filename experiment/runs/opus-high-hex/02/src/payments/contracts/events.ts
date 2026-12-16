import type { IntegrationEvent } from '../../shared/application/ports';

/** Публикуемые контекстом payments интеграционные события. */

export const PAYMENT_SUCCEEDED = 'payments.PaymentSucceeded' as const;
export const PAYMENT_REFUNDED = 'payments.PaymentRefunded' as const;

export interface PaymentSucceeded extends IntegrationEvent {
  readonly type: typeof PAYMENT_SUCCEEDED;
  readonly paymentId: string;
  readonly orderId: string;
  readonly amountKopecks: number;
  readonly method: 'card' | 'paypal';
}

export interface PaymentRefunded extends IntegrationEvent {
  readonly type: typeof PAYMENT_REFUNDED;
  readonly paymentId: string;
  readonly orderId: string;
  readonly customerId: string;
  readonly amountKopecks: number;
  readonly method: 'card' | 'paypal';
  readonly refundId: string;
}
