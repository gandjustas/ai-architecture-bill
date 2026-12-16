import { ForbiddenError } from '../../../../shared/domain/errors';
import { Actor } from '../../../../shared/domain/actor';
import { Payment } from '../../domain/payment';
import { OrdersPort } from '../ports/orders-port';
import { PaymentRepository } from '../ports/payment-repository';

export class ListOrderPayments {
  constructor(
    private readonly orders: OrdersPort,
    private readonly payments: PaymentRepository
  ) {}

  async execute(input: { orderId: string } & Actor): Promise<Payment[]> {
    const order = await this.orders.getOrderForPayment(input.orderId);
    const regionalStaff =
      (input.role === 'admin' || input.role === 'support') &&
      order.deliveryRegion === input.region;
    if (order.userId !== input.userId && !regionalStaff) {
      throw new ForbiddenError('You can only view payments of your own orders or orders in your region');
    }
    return this.payments.listByOrder(input.orderId);
  }
}
