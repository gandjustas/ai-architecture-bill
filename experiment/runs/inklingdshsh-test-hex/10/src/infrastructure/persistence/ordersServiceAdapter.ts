import type { OrderService, OrderView } from '../../contexts/payments/ports/orderService.js';
import type { OrdersRepository } from '../../contexts/orders/ports/orderRepository.js';
import type { TransactionHandle } from '../../shared/transaction.js';

/** Infrastructure adapter: implements the payments context's explicit
 *  OrderService interface on top of the orders repository. The payments
 *  context never touches the orders repository directly. */
export class OrdersServiceAdapter implements OrderService {
  constructor(private readonly orders: OrdersRepository) {}

  async findById(id: string, exec?: TransactionHandle): Promise<OrderView | null> {
    const order = await this.orders.findById(id, exec);
    if (!order) return null;
    return {
      id: order.id,
      userId: order.userId,
      status: order.status,
      totalKopecks: order.totalKopecks,
      currency: order.currency,
      deliveryRegion: order.deliveryRegion,
    };
  }

  async markPaid(id: string, exec?: TransactionHandle): Promise<void> {
    await this.orders.updateStatus(id, 'paid', { paidAt: new Date() }, exec);
  }
}
