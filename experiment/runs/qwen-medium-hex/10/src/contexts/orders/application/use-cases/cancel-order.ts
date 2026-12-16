import { ConflictError, ForbiddenError, NotFoundError } from '../../../../shared/domain/errors';
import { Actor } from '../../../../shared/domain/actor';
import { cancelOrder, Order } from '../../domain/order';
import { CatalogPort } from '../ports/catalog-port';
import { OrderNotifier } from '../ports/order-notifier';
import { OrderRepository } from '../ports/order-repository';
import { RefundPort } from '../ports/refund-port';

export class CancelOrder {
  constructor(
    private readonly orders: OrderRepository,
    private readonly catalog: CatalogPort,
    private readonly refunds: RefundPort,
    private readonly notifier: OrderNotifier
  ) {}

  async execute(input: { orderId: string; reason: string } & Actor): Promise<Order> {
    const order = await this.orders.findById(input.orderId);
    if (!order) {
      throw new NotFoundError('Order not found');
    }
    const regionalStaff =
      (input.role === 'admin' || input.role === 'manager') &&
      order.deliveryAddress.region === input.region;
    if (order.userId !== input.userId && !regionalStaff) {
      throw new ForbiddenError('You can only cancel your own orders or orders in your region');
    }

    const cancelled = cancelOrder(order);

    const refundedKopecks = await this.refunds.refundOrder(order.id, input.reason);
    const refundAmountKopecks = refundedKopecks > 0 ? refundedKopecks : null;

    const updated = await this.orders.updateStatus(order.id, order.status, 'cancelled');
    if (!updated) {
      throw new ConflictError('Order status has changed, cancellation is no longer possible');
    }

    const returned = await this.orders.listReturnedItems(order.id);
    const returnedByProduct = new Map(returned.map((item) => [item.productId, item.quantity]));
    const toRelease = cancelled.items
      .map((item) => ({
        productId: item.productId,
        quantity: item.quantity - (returnedByProduct.get(item.productId) ?? 0),
      }))
      .filter((item) => item.quantity > 0);
    if (toRelease.length > 0) {
      await this.catalog.releaseStock(toRelease);
    }
    await this.notifier.notifyOrderCancelled({
      userId: order.userId,
      orderId: order.id,
      reason: input.reason,
      refundAmountKopecks,
    });
    return cancelled;
  }
}
