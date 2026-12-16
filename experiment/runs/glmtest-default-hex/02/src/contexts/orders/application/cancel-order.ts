import { ConflictError, ForbiddenError, NotFoundError } from '../../../shared/errors';
import { requireUuid } from '../../../shared/validation';
import { Actor } from '../../users/domain/user';
import { Order } from '../domain/order';
import { CartLine, CatalogGateway, OrderEventNotifier, OrderRefundPort, OrderRepository } from '../domain/ports';

/**
 * Use case: cancel an order.
 *
 * - A pending order is cancelled outright: reserved stock goes back, no money
 *   moved yet.
 * - A paid order is cancelled only after a successful refund through the
 *   provider it was paid with; if the refund fails the order stays paid.
 * - A delivered order cannot be cancelled (rejected by the domain model).
 * - The buyer is notified about every successful cancellation.
 */
export class CancelOrder {
  constructor(
    private readonly orders: OrderRepository,
    private readonly catalog: CatalogGateway,
    private readonly refunds: OrderRefundPort,
    private readonly notifier: OrderEventNotifier,
  ) {}

  async execute(actor: Actor, orderId: unknown): Promise<Order> {
    const order = await this.orders.findById(requireUuid(orderId, 'orderId'));
    if (!order) {
      throw new NotFoundError('order not found');
    }
    if (actor.role !== 'admin' && order.userId !== actor.userId) {
      throw new ForbiddenError('access to the order is denied');
    }

    let refunded = false;
    if (order.status === 'paid') {
      refunded = await this.refunds.refundOrderPayment(order.id);
      if (!refunded) {
        throw new ConflictError('refund failed, the order remains paid');
      }
    }

    order.cancel();
    const lines: CartLine[] = order.items.map((item) => ({
      productId: item.productId,
      quantity: item.quantity,
    }));
    await this.catalog.releaseStock(lines);
    await this.orders.updateStatus(order.id, order.status);
    await this.notifier.notifyOrderCancelled(order, refunded);
    return order;
  }
}
