import { ForbiddenError, NotFoundError } from '../../../shared/errors';
import { requireUuid } from '../../../shared/validation';
import { Actor } from '../../users/domain/user';
import { Order } from '../domain/order';
import { OrderRepository } from '../domain/ports';

/** Use case: read a single order (owner or administrator). */
export class GetOrder {
  constructor(private readonly orders: OrderRepository) {}

  async execute(actor: Actor, orderId: unknown): Promise<Order> {
    const order = await this.orders.findById(requireUuid(orderId, 'orderId'));
    if (!order) {
      throw new NotFoundError('order not found');
    }
    if (actor.role !== 'admin' && order.userId !== actor.userId) {
      throw new ForbiddenError('access to the order is denied');
    }
    return order;
  }
}
