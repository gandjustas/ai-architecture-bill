import { ForbiddenError, NotFoundError } from '../../../shared/errors';
import { requireUuid } from '../../../shared/validation';
import { Actor } from '../../users/domain/user';
import { Order } from '../domain/order';
import { CartLine, CatalogGateway, OrderRepository } from '../domain/ports';

/**
 * Use case: cancel a pending (not yet paid) order and return the reserved
 * stock to the warehouse. Paid and already cancelled orders are rejected by
 * the domain model.
 */
export class CancelOrder {
  constructor(
    private readonly orders: OrderRepository,
    private readonly catalog: CatalogGateway,
  ) {}

  async execute(actor: Actor, orderId: unknown): Promise<Order> {
    const order = await this.orders.findById(requireUuid(orderId, 'orderId'));
    if (!order) {
      throw new NotFoundError('order not found');
    }
    if (actor.role !== 'admin' && order.userId !== actor.userId) {
      throw new ForbiddenError('access to the order is denied');
    }
    order.cancel();
    const lines: CartLine[] = order.items.map((item) => ({
      productId: item.productId,
      quantity: item.quantity,
    }));
    await this.catalog.releaseStock(lines);
    await this.orders.updateStatus(order.id, order.status);
    return order;
  }
}
