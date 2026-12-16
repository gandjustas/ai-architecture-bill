import { DomainEvent } from '../../../shared/application/event-bus';
import { MarkOrderPaid } from './use-cases/mark-order-paid';

export const ORDER_FULLY_PAID_EVENT = 'payments.order-fully-paid';

export interface OrderFullyPaidEvent extends DomainEvent {
  type: typeof ORDER_FULLY_PAID_EVENT;
  orderId: string;
}

export class OrderFullyPaidHandler {
  constructor(private readonly markOrderPaid: MarkOrderPaid) {}

  async handle(event: OrderFullyPaidEvent): Promise<void> {
    await this.markOrderPaid.execute(event.orderId);
  }
}
