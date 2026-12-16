import { startAssembly, Order } from '../../domain/orders/order';
import { OrderRepository } from '../../domain/orders/orderRepository';
import { NotFoundError, ValidationError } from '../../domain/shared/errors';

export interface StartAssemblyCommand {
  readonly orderId: string;
}

/**
 * Marks the order as entered assembly. Only orders in pending_payment or paid
 * status may enter assembly — cancelled/delivered orders and orders already
 * in assembly are rejected.
 */
export class MarkAssemblyStartedUseCase {
  constructor(private readonly orders: OrderRepository) {}

  async execute(command: StartAssemblyCommand): Promise<Order> {
    if (!command.orderId) throw new ValidationError('orderId is required');

    const order = await this.orders.findById(command.orderId);
    if (!order) throw new NotFoundError('Order', command.orderId);

    const started = startAssembly(order);
    return this.orders.save(started);
  }
}
