import { NotFoundError } from '../../../../shared/domain/errors';
import { OrderForPayment } from '../orders-api';
import { OrderRepository } from '../ports/order-repository';

export class GetOrderForPayment {
  constructor(private readonly orders: OrderRepository) {}

  async execute(orderId: string): Promise<OrderForPayment> {
    const order = await this.orders.findById(orderId);
    if (!order) {
      throw new NotFoundError('Order not found');
    }
    return {
      id: order.id,
      userId: order.userId,
      deliveryRegion: order.deliveryAddress.region,
      totalKopecks: order.totalKopecks,
      currency: order.currency,
      status: order.status,
    };
  }
}
