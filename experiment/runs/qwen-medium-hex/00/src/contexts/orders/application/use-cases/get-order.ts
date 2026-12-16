import { ForbiddenError, NotFoundError } from '../../../../shared/domain/errors';
import { Role } from '../../../../shared/domain/actor';
import { Order } from '../../domain/order';
import { OrderRepository } from '../ports/order-repository';

export class GetOrder {
  constructor(private readonly orders: OrderRepository) {}

  async execute(input: { orderId: string; userId: string; role: Role }): Promise<Order> {
    const order = await this.orders.findById(input.orderId);
    if (!order) {
      throw new NotFoundError('Order not found');
    }
    if (order.userId !== input.userId && input.role !== 'admin') {
      throw new ForbiddenError('You can only view your own orders');
    }
    return order;
  }
}
