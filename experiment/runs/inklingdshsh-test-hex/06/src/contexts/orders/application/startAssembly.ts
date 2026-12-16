import { ConflictError, ForbiddenError, NotFoundError } from '../../../shared/errors.js';
import type { OrdersRepository } from '../ports/orderRepository.js';
import type { UserRole } from '../../users/domain/user.js';
import type { Order as OrderType } from '../domain/order.js';

/**
 * Marks order assembly as started — an admin-only fulfillment action.
 * The marker does not change the order status (pending_payment or paid) —
 * it only forbids cancellation of the order from this point on.
 */
export class StartAssembly {
  constructor(private readonly deps: { orders: OrdersRepository }) {}

  async execute(orderId: string, role: UserRole): Promise<OrderType> {
    if (role !== 'admin') {
      throw new ForbiddenError('only admins can start assembly');
    }
    const order = await this.deps.orders.findById(orderId);
    if (!order) {
      throw new NotFoundError('order not found');
    }
    if (order.status === 'cancelled') {
      throw new ConflictError('cancelled order cannot be assembled');
    }
    if (order.status === 'delivered') {
      throw new ConflictError('delivered order cannot be assembled');
    }
    if (order.assemblyStartedAt) {
      throw new ConflictError('assembly has already started');
    }
    return this.deps.orders.updateStatus(order.id, order.status, { assemblyStartedAt: new Date() });
  }
}
