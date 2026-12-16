import { ConflictError, ForbiddenError, NotFoundError } from '../../../shared/errors';
import { requireUuid } from '../../../shared/validation';
import { AccessPolicy } from '../../users/domain/access-policy';
import { Actor } from '../../users/domain/user';
import { Order } from '../domain/order';
import { CartLine, CatalogGateway, OrderEventNotifier, OrderRefundPort, OrderRepository } from '../domain/ports';

/**
 * Use case: cancel an order.
 *
 * - The owner or an administrator may cancel; managers and support cannot.
 * - A pending order is cancelled outright: reserved stock goes back, no money
 *   moved yet.
 * - A paid order (or a delivered one, which only an administrator may cancel)
   is cancelled only after a successful refund through the provider it was
 *   paid with; if the refund fails the order keeps its status.
 * - The buyer is notified about every successful cancellation.
 */
export class CancelOrder {
  constructor(
    private readonly orders: OrderRepository,
    private readonly catalog: CatalogGateway,
    private readonly refunds: OrderRefundPort,
    private readonly notifier: OrderEventNotifier,
    private readonly policy: AccessPolicy,
  ) {}

  async execute(actor: Actor, orderId: unknown): Promise<Order> {
    const order = await this.orders.findById(requireUuid(orderId, 'orderId'));
    if (!order) {
      throw new NotFoundError('order not found');
    }
    if (!this.policy.canInitiateCancel(actor, order.userId)) {
      throw new ForbiddenError('access to the order is denied');
    }
    if (order.status === 'delivered' && !this.policy.canForceCancel(actor)) {
      throw new ForbiddenError('only administrators can cancel delivered orders');
    }

    let refunded = false;
    if (order.status === 'paid' || order.status === 'delivered') {
      refunded = await this.refunds.refundOrderPayment(order.id);
      if (!refunded) {
        throw new ConflictError(`refund failed, the order remains ${order.status}`);
      }
    }

    order.cancel({ force: order.status === 'delivered' });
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