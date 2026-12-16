import { OrderRepository } from '../../contexts/orders/domain/order-repository';
import {
  OrderGateway,
  PayableOrder,
} from '../../contexts/payments/application/ports/order-gateway';

/**
 * Glue adapter (wired in the composition root): implements the payments
 * context's OrderGateway port on top of the orders context's repository.
 * The payments context only sees the PayableOrder projection.
 */
export class OrderGatewayAdapter implements OrderGateway {
  constructor(private readonly orders: OrderRepository) {}

  async getOrderById(orderId: string): Promise<PayableOrder | null> {
    const order = await this.orders.findById(orderId);
    if (!order) {
      return null;
    }
    return {
      id: order.id,
      userId: order.userId,
      status: order.status,
      totalKopecks: order.totalKopecks,
    };
  }
}
