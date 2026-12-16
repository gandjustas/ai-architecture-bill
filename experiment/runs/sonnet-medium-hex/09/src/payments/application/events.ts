import { Currency } from '../../shared/domain/currency';
import { DomainEvent } from '../../shared/domain/ports';

/** Публичное событие контекста payments. */
export const PAYMENT_SUCCEEDED = 'payments.payment-succeeded';
export interface PaymentSucceeded extends DomainEvent {
  type: typeof PAYMENT_SUCCEEDED;
  orderId: string;
  paymentId: string;
}

export const PAYMENT_REFUNDED = 'payments.payment-refunded';
export interface PaymentRefunded extends DomainEvent {
  type: typeof PAYMENT_REFUNDED;
  orderId: string;
  amountKopecks: number;
  currency: Currency;
  reason: string;
}

/** Контракт события, на которое подписан payments (публикует контекст orders). */
export const ORDER_CANCELLED = 'orders.order-cancelled';
export interface OrderCancelledEvent extends DomainEvent {
  type: typeof ORDER_CANCELLED;
  orderId: string;
  wasPaid: boolean;
  reason: string;
}
