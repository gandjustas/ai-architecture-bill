import { markOrderPaid, Order } from '../../domain/orders/order';
import { OrderRepository } from '../../domain/orders/orderRepository';
import { NotFoundError, ValidationError } from '../../domain/shared/errors';

export interface MarkOrderPaidCommand {
  readonly orderId: string;
}

/**
 * Marks an order as paid after payment succeeds. Driven by the `order_paid`
 * domain event (published by the payments context), never by the HTTP layer.
 */
export class MarkOrderPaidUseCase {
  constructor(private readonly orders: OrderRepository) {}

  async execute(command: MarkOrderPaidCommand): Promise<Order> {
    if (!command.orderId) throw new ValidationError('orderId is required');
    const order = await this.orders.findById(command.orderId);
    if (!order) throw new NotFoundError('Order', command.orderId);
    if (order.status === 'paid') return order; // idempotent
    if (order.status === 'cancelled') return order; // do not revive a cancelled order

    return this.orders.save(markOrderPaid(order));
  }
}
