import { NotFoundError } from '../../../shared/errors';
import { Order } from '../domain/order';
import { OrderRepository } from '../domain/ports';

/**
 * Use case: transition an order into the "paid" state. Invoked by the
 * payments context (through the composition root adapter) after a successful
 * charge.
 */
export class MarkOrderPaid {
  constructor(private readonly orders: OrderRepository) {}

  async execute(orderId: string): Promise<Order> {
    const order = await this.orders.findById(orderId);
    if (!order) {
      throw new NotFoundError('order not found');
    }
    order.markPaid();
    await this.orders.updateStatus(order.id, order.status, null);
    return order;
  }
}
