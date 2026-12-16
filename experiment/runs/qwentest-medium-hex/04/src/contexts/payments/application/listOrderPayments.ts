import { Actor } from '../../../shared/actor';
import { ForbiddenError, NotFoundError } from '../../../shared/errors';
import { Payment } from '../domain/payment';
import { OrdersPort, PaymentRepository } from './ports';

export class ListOrderPayments {
  constructor(
    private readonly orders: OrdersPort,
    private readonly payments: PaymentRepository,
  ) {}

  async execute(actor: Actor, orderId: string): Promise<Payment[]> {
    const order = await this.orders.findOrder(orderId);
    if (!order) {
      throw new NotFoundError('order not found');
    }
    if (order.userId !== actor.userId && actor.role !== 'support' && actor.role !== 'admin') {
      throw new ForbiddenError('not allowed to view payments of this order');
    }
    return this.payments.listByOrder(orderId);
  }
}
