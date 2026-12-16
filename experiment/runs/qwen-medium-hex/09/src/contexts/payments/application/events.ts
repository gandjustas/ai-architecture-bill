import { DomainEvent } from '../../../shared/application/event-bus';

export const ORDER_FULLY_PAID_EVENT = 'payments.order-fully-paid';

export interface OrderFullyPaidEvent extends DomainEvent {
  type: typeof ORDER_FULLY_PAID_EVENT;
  orderId: string;
  paymentId: string;
}
