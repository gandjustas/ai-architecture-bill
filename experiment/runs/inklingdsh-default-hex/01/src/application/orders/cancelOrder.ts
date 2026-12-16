import { cancelOrder, Order } from '../../domain/orders/order';
import { OrderRepository } from '../../domain/orders/orderRepository';
import { ForbiddenError, NotFoundError, ValidationError } from '../../domain/shared/errors';
import { StockManager } from './ports/stockManager';

export interface CancelOrderCommand {
  readonly orderId: string;
  readonly userId: string;
  readonly role: string;
}

/**
 * Cancels an unpaid order and returns reserved stock to the catalog.
 * Only the order owner or an admin may cancel.
 */
export class CancelOrderUseCase {
  constructor(
    private readonly orders: OrderRepository,
    private readonly stock: StockManager,
  ) {}

  async execute(command: CancelOrderCommand): Promise<Order> {
    if (!command.orderId) throw new ValidationError('orderId is required');

    const order = await this.orders.findById(command.orderId);
    if (!order) throw new NotFoundError('Order', command.orderId);

    if (command.role !== 'admin' && order.userId !== command.userId) {
      throw new ForbiddenError('You can only cancel your own orders');
    }

    const cancelled = cancelOrder(order); // throws ConflictError if already paid/cancelled

    // Return stock before marking the order cancelled:
    // if restock fails, the cancel is not persisted (stock stays reserved).
    for (const item of order.items) {
      await this.stock.increment(item.productId, item.quantity);
    }

    return this.orders.save(cancelled);
  }
}
