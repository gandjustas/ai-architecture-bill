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

export interface RefundSucceeded extends DomainEvent {
  readonly type: typeof REFUND_SUCCEEDED;
  readonly refundId: string;
  readonly orderId: string;
  readonly amountKopecks: number;
  /** Валюта возврата = валюта исходного платежа и заказа. */
  readonly currency: Currency;
}

export interface RefundFailed extends DomainEvent {
  readonly type: typeof REFUND_FAILED;
  readonly orderId: string;
  readonly reason: string;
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
  readonly reason: string;
}
