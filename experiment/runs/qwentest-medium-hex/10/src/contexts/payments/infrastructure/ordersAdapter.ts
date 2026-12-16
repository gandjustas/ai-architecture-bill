import {
  FindOrderById,
  FindOrderByIdForUpdate,
  MarkOrderPaid,
} from '../../orders/application/usecases';
import { OrdersPort, OrderView } from '../application/ports';
import { Order } from '../../orders/domain/order';

/** Adapts the orders context's use cases to the port declared by the payments context. */
export class OrdersAdapter implements OrdersPort {
  constructor(
    private readonly findOrderById: FindOrderById,
    private readonly findOrderByIdForUpdate: FindOrderByIdForUpdate,
    private readonly markOrderPaid: MarkOrderPaid,
  ) {}

  async findOrder(orderId: string): Promise<OrderView | null> {
    return this.toView(await this.findOrderById.execute(orderId));
  }

  async findOrderForUpdate(orderId: string): Promise<OrderView | null> {
    return this.toView(await this.findOrderByIdForUpdate.execute(orderId));
  }

  markPaid(orderId: string): Promise<void> {
    return this.markOrderPaid.execute(orderId);
  }

  private toView(order: Order | null): OrderView | null {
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
}
