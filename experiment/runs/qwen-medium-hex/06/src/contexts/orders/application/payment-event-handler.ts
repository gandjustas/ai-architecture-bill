import { DomainEvent } from '../../../shared/application/event-bus';
import { MarkOrderPaid } from './use-cases/mark-order-paid';

export const PAYMENT_SUCCEEDED_EVENT = 'payments.payment-succeeded';

export interface PaymentSucceededEvent extends DomainEvent {
  type: typeof PAYMENT_SUCCEEDED_EVENT;
  orderId: string;
}

export class PaymentSucceededHandler {
  constructor(private readonly markOrderPaid: MarkOrderPaid) {}

  async handle(event: PaymentSucceededEvent): Promise<void> {
    await this.markOrderPaid.execute(event.orderId);
  }
}
