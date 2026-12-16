import { markOrderDelivered, Order } from '../../domain/orders/order';
import { OrderRepository } from '../../domain/orders/orderRepository';
import { NotFoundError, ValidationError } from '../../domain/shared/errors';

export interface DeliverOrderCommand {
  readonly orderId: string;
}

/**
 * Marks an order as delivered. Allowed for paid orders only (domain enforces).
 * Callers must enforce that only admins call this (enforced in the HTTP layer).
 */
export class MarkOrderDeliveredUseCase {
  constructor(private readonly orders: OrderRepository) {}

  async execute(command: DeliverOrderCommand): Promise<Order> {
    if (!command.orderId) throw new ValidationError('orderId is required');
    const order = await this.orders.findById(command.orderId);
    if (!order) throw new NotFoundError('Order', command.orderId);
    return this.orders.save(markOrderDelivered(order));
  }
}
