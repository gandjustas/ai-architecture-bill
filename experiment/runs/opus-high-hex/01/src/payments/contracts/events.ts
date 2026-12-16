import type { IntegrationEvent } from '../../shared/application/ports';

/** Публикуемые контекстом payments интеграционные события. */

export const PAYMENT_SUCCEEDED = 'payments.PaymentSucceeded' as const;

export interface PaymentSucceeded extends IntegrationEvent {
  readonly type: typeof PAYMENT_SUCCEEDED;
  readonly paymentId: string;
  readonly orderId: string;
  readonly amountKopecks: number;
  readonly method: 'card' | 'paypal';
}
