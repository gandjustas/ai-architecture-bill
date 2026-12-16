import { ForbiddenError } from '../../../../shared/domain/errors';
import { Payment } from '../../domain/payment';
import { OrdersPort } from '../ports/orders-port';
import { PaymentRepository } from '../ports/payment-repository';
import { Role } from '../../../../shared/domain/actor';

export class ListOrderPayments {
  constructor(
    private readonly orders: OrdersPort,
    private readonly payments: PaymentRepository
  ) {}

  async execute(input: { orderId: string; userId: string; role: Role }): Promise<Payment[]> {
    const order = await this.orders.getOrderForPayment(input.orderId);
    const seesAll = input.role === 'admin' || input.role === 'support';
    if (order.userId !== input.userId && !seesAll) {
      throw new ForbiddenError('You can only view payments of your own orders');
    }
    return this.payments.listByOrder(input.orderId);
  }
}
