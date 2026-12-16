import { ConflictError, NotFoundError } from '../../../../shared/domain/errors';
import { markOrderDelivered, Order } from '../../domain/order';
import { OrderRepository } from '../ports/order-repository';

export class MarkOrderDelivered {
  constructor(private readonly orders: OrderRepository) {}

  async execute(orderId: string): Promise<Order> {
    const order = await this.orders.findById(orderId);
    if (!order) {
      throw new NotFoundError('Order not found');
    }
    const delivered = markOrderDelivered(order);
    const updated = await this.orders.updateStatus(orderId, 'paid', 'delivered');
    if (!updated) {
      throw new ConflictError('Order status has changed, delivery is no longer possible');
    }
    return delivered;
  }
}
