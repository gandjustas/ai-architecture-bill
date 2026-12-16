import { ConflictError, ForbiddenError, NotFoundError } from '../../../shared/errors.js';
import type { OrdersRepository } from '../ports/orderRepository.js';
import type { UserRole } from '../../users/domain/user.js';
import type { Order as OrderType } from '../domain/order.js';

/** Marks a paid order as delivered. Admin-only (fulfillment action). */
export class DeliverOrder {
  constructor(private readonly deps: { orders: OrdersRepository }) {}

  async execute(orderId: string, role: UserRole): Promise<OrderType> {
    if (role !== 'admin') {
      throw new ForbiddenError('only admins can deliver orders');
    }
    const order = await this.deps.orders.findById(orderId);
    if (!order) {
      throw new NotFoundError('order not found');
    }
    if (order.status === 'delivered') {
      throw new ConflictError('order is already delivered');
    }
    if (order.status === 'cancelled') {
      throw new ConflictError('cancelled order cannot be delivered');
    }
    if (order.status !== 'paid') {
      throw new ConflictError('only paid orders can be delivered');
    }
    return this.deps.orders.updateStatus(order.id, 'delivered', { deliveredAt: new Date() });
  }
}
