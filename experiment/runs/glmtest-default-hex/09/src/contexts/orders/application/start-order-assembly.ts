import { ForbiddenError, NotFoundError } from '../../../shared/errors';
import { requireUuid } from '../../../shared/validation';
import { AccessPolicy } from '../../users/domain/access-policy';
import { Actor } from '../../users/domain/user';
import { Order } from '../domain/order';
import { OrderRepository } from '../domain/ports';

/**
 * Use case: start the assembly (picking/packing) stage of an order. Once
 * started, the order can no longer be cancelled. Administrators only.
 */
export class StartOrderAssembly {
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
    order.startAssembly();
    await this.orders.updateAssemblyStarted(order.id, order.assemblyStarted);
    return order;
  }
}
