import { ForbiddenError, NotFoundError } from '../../../../shared/domain/errors';
import { Actor } from '../../../../shared/domain/actor';
import { Order } from '../../domain/order';
import { OrderRepository } from '../ports/order-repository';

export class GetOrder {
  constructor(private readonly orders: OrderRepository) {}

  async execute(input: { orderId: string } & Actor): Promise<Order> {
    const order = await this.orders.findById(input.orderId);
    if (!order) {
      throw new NotFoundError('Order not found');
    }
    const regionalStaff =
      (input.role === 'admin' || input.role === 'manager') &&
      order.deliveryAddress.region === input.region;
    if (order.userId !== input.userId && !regionalStaff) {
      throw new ForbiddenError('You can only view your own orders or orders in your region');
    }
    return order;
  }
}
