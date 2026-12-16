import { DomainEvent } from '../../../shared/application/event-bus';

export const PAYMENT_SUCCEEDED_EVENT = 'payments.payment-succeeded';

export interface PaymentSucceededEvent extends DomainEvent {
  type: typeof PAYMENT_SUCCEEDED_EVENT;
  orderId: string;
  paymentId: string;
}
