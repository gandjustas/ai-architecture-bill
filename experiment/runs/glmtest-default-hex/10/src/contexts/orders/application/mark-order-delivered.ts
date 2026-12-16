import { ForbiddenError, NotFoundError } from '../../../shared/errors';
import { requireUuid } from '../../../shared/validation';
import { AccessPolicy } from '../../users/domain/access-policy';
import { Actor } from '../../users/domain/user';
import { Order } from '../domain/order';
import { OrderRepository } from '../domain/ports';

/** Use case: mark a paid order as delivered (fulfillment, admin only). */
export class MarkOrderDelivered {
  constructor(
    private readonly orders: OrderRepository,
    private readonly policy: AccessPolicy,
  ) {}

  async execute(actor: Actor, orderId: unknown): Promise<Order> {
    const order = await this.orders.findById(requireUuid(orderId, 'orderId'));
    if (!order) {
      throw new NotFoundError('order not found');
    }
    if (!this.policy.canFulfillOrder(actor, order.deliveryRegion)) {
      throw new ForbiddenError('admin privileges required');
    }
    order.markDelivered();
    await this.orders.updateStatus(order.id, order.status, null);
    return order;
  }
}
