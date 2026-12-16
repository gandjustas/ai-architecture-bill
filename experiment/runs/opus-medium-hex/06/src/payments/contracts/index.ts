/** Публичный контракт контекста payments: публикуемые события. Суммы — в валюте заказа. */
import { IntegrationEvent } from '../../shared/application/events';
import { MoneyDto } from '../../shared/domain/money';

export type PaymentMethodCode = 'CARD' | 'PAYPAL';

export const PAYMENT_SUCCEEDED = 'payments.PaymentSucceeded';
export const PAYMENT_DECLINED = 'payments.PaymentDeclined';
export const PAYMENT_REFUNDED = 'payments.PaymentRefunded';

export type PaymentRefundedEvent = IntegrationEvent<
  typeof PAYMENT_REFUNDED,
  {
    refundId: string;
    paymentId: string;
    orderId: string;
    customerId: string;
    amount: MoneyDto;
    method: PaymentMethodCode;
    /** Причина возврата (= причина отмены заказа). */
    reason: string;
  }
>;

export type PaymentSucceededEvent = IntegrationEvent<
  typeof PAYMENT_SUCCEEDED,
  { paymentId: string; orderId: string; customerId: string; amount: MoneyDto; method: PaymentMethodCode }
>;

export type PaymentDeclinedEvent = IntegrationEvent<
  typeof PAYMENT_DECLINED,
  { paymentId: string; orderId: string; customerId: string; amount: MoneyDto; method: PaymentMethodCode; reason: string }
>;
