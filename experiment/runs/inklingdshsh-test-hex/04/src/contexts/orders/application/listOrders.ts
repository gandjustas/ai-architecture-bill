import { ForbiddenError, NotFoundError } from '../../../shared/errors.js';
import { canViewAllOrders, type UserRole } from '../../users/domain/user.js';
import type { OrdersRepository } from '../ports/orderRepository.js';
import type { Order } from '../domain/order.js';

/** Buyers see their own orders; manager and admin see everything. */
export class ListOrders {
  constructor(private readonly deps: { orders: OrdersRepository }) {}

  async execute(userId: string, role: UserRole): Promise<Order[]> {
    if (canViewAllOrders(role)) {
      return this.deps.orders.findAll();
    }
    return this.deps.orders.findByUserId(userId);
  }
}

export class GetOrder {
  constructor(private readonly deps: { orders: OrdersRepository }) {}

  async execute(orderId: string, userId: string, role: UserRole): Promise<Order> {
    const order = await this.deps.orders.findById(orderId);
    if (!order) {
      throw new NotFoundError('order not found');
    }
    if (!canViewAllOrders(role) && order.userId !== userId) {
      throw new ForbiddenError('you can only view your own orders');
    }
    return order;
  }
}
