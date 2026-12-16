import { Order } from '../../domain/orders/order';
import { OrderRepository } from '../../domain/orders/orderRepository';
import { ValidationError } from '../../domain/shared/errors';

export class GetMyOrdersUseCase {
  constructor(private readonly orders: OrderRepository) {}

  /** Returns only the orders belonging to `userId`. */
  async execute(userId: string): Promise<Order[]> {
    if (!userId) throw new ValidationError('userId is required');
    return this.orders.findByUserId(userId);
  }
}

export class GetAllOrdersUseCase {
  constructor(private readonly orders: OrderRepository) {}

  /**
   * Returns only orders delivered to `region`.
   * A null/empty region matches nothing — region-less staff see no orders.
   */
  async execute(region: string | null): Promise<Order[]> {
    if (!region || region.trim().length === 0) return [];
    const orders = await this.orders.findAll();
    const target = region.trim();
    return orders.filter((o) => o.deliveryRegion === target);
  }
}

export class GetOrderUseCase {
  constructor(private readonly orders: OrderRepository) {}

  /** Returns a single order; caller must enforce access rules. */
  async execute(orderId: string): Promise<Order | null> {
    if (!orderId) throw new ValidationError('orderId is required');
    return this.orders.findById(orderId);
  }
}
