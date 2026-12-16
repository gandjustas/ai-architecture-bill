import { FindOrderById, MarkOrderPaid } from '../../orders/application/usecases';
import { OrdersPort, OrderView } from '../application/ports';

/** Adapts the orders context's use cases to the port declared by the payments context. */
export class OrdersAdapter implements OrdersPort {
  constructor(
    private readonly findOrderById: FindOrderById,
    private readonly markOrderPaid: MarkOrderPaid,
  ) {}

  async findOrder(orderId: string): Promise<OrderView | null> {
    const order = await this.findOrderById.execute(orderId);
    if (!order) return null;
    return {
      id: order.id,
      userId: order.userId,
      status: order.status,
      totalKopecks: order.totalKopecks,
      currency: order.currency,
    };
  }

  markPaid(orderId: string): Promise<void> {
    return this.markOrderPaid.execute(orderId);
  }
}
