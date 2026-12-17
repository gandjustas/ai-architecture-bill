import { OrderRepository } from '../../../domain/orders/ports';
import { OrdersGateway } from '../../../domain/payments/ports';

/**
 * Infrastructure implementation of the payments -> orders port: delivery
 * regions of orders, used to scope payments visible to support staff.
 * Built on top of the orders context repository (adapter-level wiring).
 */
export class OrdersRegionGateway implements OrdersGateway {
  constructor(private readonly orders: OrderRepository) {}

  async getDeliveryRegions(orderIds: string[]): Promise<Map<string, string | null>> {
    const result = new Map<string, string | null>();
    for (const id of new Set(orderIds)) {
      const order = await this.orders.findById(id);
      result.set(id, order ? order.deliveryRegion : null);
    }
    return result;
  }
}