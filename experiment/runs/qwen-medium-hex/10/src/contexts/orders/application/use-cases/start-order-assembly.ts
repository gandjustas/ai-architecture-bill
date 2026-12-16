import { ConflictError, NotFoundError } from '../../../../shared/domain/errors';
import { Order, startOrderAssembly } from '../../domain/order';
import { OrderRepository } from '../ports/order-repository';

export class StartOrderAssembly {
  constructor(private readonly orders: OrderRepository) {}

  async execute(orderId: string): Promise<Order> {
    const order = await this.orders.findById(orderId);
    if (!order) {
      throw new NotFoundError('Order not found');
    }
    const started = startOrderAssembly(order);
    const updated = await this.orders.startAssembly(orderId);
    if (!updated) {
      throw new ConflictError('Order status has changed, assembly cannot be started');
    }
    return started;
  }
}
