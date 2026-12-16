import { OrderRepository } from '../../domain/orders/orderRepository';
import { OrderRegionLookup } from '../payments/ports/orderRegionLookup';

/**
 * Implements the payments context's OrderRegionLookup port using the orders repository.
 * Keeps the payments context decoupled from the orders repository.
 */
export class OrderRegionService implements OrderRegionLookup {
  constructor(private readonly orders: OrderRepository) {}

  async regionOf(orderId: string): Promise<string | null> {
    const order = await this.orders.findById(orderId);
    return order?.deliveryRegion ?? null;
  }
}
