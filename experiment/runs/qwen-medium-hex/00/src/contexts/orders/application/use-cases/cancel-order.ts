import { ConflictError, ForbiddenError, NotFoundError } from '../../../../shared/domain/errors';
import { Role } from '../../../../shared/domain/actor';
import { cancelOrder, Order } from '../../domain/order';
import { CatalogPort } from '../ports/catalog-port';
import { OrderRepository } from '../ports/order-repository';

export class CancelOrder {
  constructor(
    private readonly orders: OrderRepository,
    private readonly catalog: CatalogPort
  ) {}

  async execute(input: { orderId: string; userId: string; role: Role }): Promise<Order> {
    const order = await this.orders.findById(input.orderId);
    if (!order) {
      throw new NotFoundError('Order not found');
    }
    if (order.userId !== input.userId && input.role !== 'admin') {
      throw new ForbiddenError('You can only cancel your own orders');
    }

    const cancelled = cancelOrder(order);
    const updated = await this.orders.updateStatus(order.id, 'pending_payment', 'cancelled');
    if (!updated) {
      throw new ConflictError('Order status has changed, cancellation is no longer possible');
    }

    await this.catalog.releaseStock(
      cancelled.items.map((item) => ({ productId: item.productId, quantity: item.quantity }))
    );
    return cancelled;
  }
}
