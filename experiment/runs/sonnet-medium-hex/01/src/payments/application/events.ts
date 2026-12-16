import { DomainEvent } from '../../shared/domain/ports';

/** Публичное событие контекста payments. */
export const PAYMENT_SUCCEEDED = 'payments.payment-succeeded';
export interface PaymentSucceeded extends DomainEvent {
  type: typeof PAYMENT_SUCCEEDED;
  orderId: string;
  paymentId: string;
}
