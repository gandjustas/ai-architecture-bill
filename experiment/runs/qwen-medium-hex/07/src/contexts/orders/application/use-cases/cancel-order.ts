import { ConflictError, ForbiddenError, NotFoundError } from '../../../../shared/domain/errors';
import { Role } from '../../../../shared/domain/actor';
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

  async execute(input: {
    orderId: string;
    userId: string;
    role: Role;
    reason: string;
  }): Promise<Order> {
    const order = await this.orders.findById(input.orderId);
    if (!order) {
      throw new NotFoundError('Order not found');
    }
    if (order.userId !== input.userId && input.role !== 'admin') {
      throw new ForbiddenError('You can only cancel your own orders');
    }

    const cancelled = cancelOrder(order);

    let refundAmountKopecks: number | null = null;
    if (order.status === 'paid') {
      await this.refunds.refundOrder(order.id, input.reason);
      refundAmountKopecks = order.totalKopecks;
    }

    const updated = await this.orders.updateStatus(order.id, order.status, 'cancelled');
    if (!updated) {
      throw new ConflictError('Order status has changed, cancellation is no longer possible');
    }

    await this.catalog.releaseStock(
      cancelled.items.map((item) => ({ productId: item.productId, quantity: item.quantity }))
    );
    await this.notifier.notifyOrderCancelled({
      userId: order.userId,
      orderId: order.id,
      reason: input.reason,
      refundAmountKopecks,
    });
    return cancelled;
  }
}
