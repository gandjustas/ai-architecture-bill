import { ForbiddenError, NotFoundError } from '../../../shared/errors.js';
import { canViewAllOrders, sameRegion, type UserRole } from '../../users/domain/user.js';
import type { OrdersRepository } from '../ports/orderRepository.js';
import type { Order } from '../domain/order.js';

/** Buyers see their own orders; manager and admin see only orders delivered to
 *  their own region. */
export class ListOrders {
  constructor(private readonly deps: { orders: OrdersRepository }) {}

  async execute(userId: string, role: UserRole, viewerRegion: string | null = null): Promise<Order[]> {
    if (canViewAllOrders(role)) {
      if (!viewerRegion) {
        // Staff without a region are scoped to nothing.
        return [];
      }
      return this.deps.orders.findByRegion(viewerRegion);
    }
    return this.deps.orders.findByUserId(userId);
  }
}

export class GetOrder {
  constructor(private readonly deps: { orders: OrdersRepository }) {}

  async execute(orderId: string, userId: string, role: UserRole, viewerRegion: string | null = null): Promise<Order> {
    const order = await this.deps.orders.findById(orderId);
    if (!order) {
      throw new NotFoundError('order not found');
    }
    if (order.userId === userId) {
      return order;
    }
    if (!canViewAllOrders(role)) {
      throw new ForbiddenError('you can only view your own orders');
    }
    if (!sameRegion(order.deliveryRegion, viewerRegion)) {
      throw new ForbiddenError('you can only view orders in your region');
    }
    return order;
  }
}
