import { OrderRepository } from '../ports/order-repository';

export class MarkOrderPaid {
  constructor(private readonly orders: OrderRepository) {}

  async execute(orderId: string): Promise<void> {
    const updated = await this.orders.updateStatus(orderId, 'pending_payment', 'paid');
    if (!updated) {
      console.warn(`Order ${orderId} is not pending payment; paid transition skipped`);
    }
  }
}
