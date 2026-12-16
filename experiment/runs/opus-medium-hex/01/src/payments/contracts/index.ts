/** Публичный контракт контекста payments: публикуемые события. */
import { IntegrationEvent } from '../../shared/application/events';

export type PaymentMethodCode = 'CARD' | 'PAYPAL';

export const PAYMENT_SUCCEEDED = 'payments.PaymentSucceeded';
export const PAYMENT_DECLINED = 'payments.PaymentDeclined';

export type PaymentSucceededEvent = IntegrationEvent<
  typeof PAYMENT_SUCCEEDED,
  { paymentId: string; orderId: string; customerId: string; amountKopecks: number; method: PaymentMethodCode }
>;

export type PaymentDeclinedEvent = IntegrationEvent<
  typeof PAYMENT_DECLINED,
  { paymentId: string; orderId: string; customerId: string; amountKopecks: number; method: PaymentMethodCode; reason: string }
>;
