import { ConflictError, ForbiddenError, NotFoundError } from '../../../shared/errors';
import { requireUuid } from '../../../shared/validation';
import { AccessPolicy } from '../../users/domain/access-policy';
import { Actor } from '../../users/domain/user';
import { Order, validateCancellationReason } from '../domain/order';
import { CartLine, CatalogGateway, OrderEventNotifier, OrderRefundPort, OrderRepository } from '../domain/ports';

/**
 * Use case: cancel an order.
 *
 * - The owner or an administrator may cancel; managers and support cannot.
 * - Cancellation is only possible before assembly has started — for paid and
 *   unpaid orders alike. State rules are checked before any money moves.
 * - A paid order is refunded (through its original provider) as part of the
 *   cancellation; if the refund fails the order stays paid.
 * - The reason given by the caller is required: it is stored on the order,
 *   recorded on the refund and included in the buyer notification.
 */
export class CancelOrder {
  constructor(
    private readonly orders: OrderRepository,
    private readonly catalog: CatalogGateway,
    private readonly refunds: OrderRefundPort,
    private readonly notifier: OrderEventNotifier,
    private readonly policy: AccessPolicy,
  ) {}

  async execute(actor: Actor, orderId: unknown, reason: unknown): Promise<Order> {
    const order = await this.orders.findById(requireUuid(orderId, 'orderId'));
    if (!order) {
      throw new NotFoundError('order not found');
    }
    if (!this.policy.canInitiateCancel(actor, order.userId, order.deliveryRegion)) {
      throw new ForbiddenError('access to the order is denied');
    }
    order.ensureCancellable();
    const cancellationReason = validateCancellationReason(reason);

    let refunded = false;
    if (order.status === 'paid') {
      refunded = await this.refunds.refundOrderPayment(order.id, cancellationReason);
      if (!refunded) {
        throw new ConflictError('refund failed, the order remains paid');
      }
    }

    order.cancel(cancellationReason);
    const lines: CartLine[] = order.items.map((item) => ({
      productId: item.productId,
      quantity: item.quantity,
    }));
    await this.catalog.releaseStock(lines);
    await this.orders.updateStatus(order.id, order.status, order.cancellationReason);
    await this.notifier.notifyOrderCancelled(order, refunded);
    return order;
  }
}
