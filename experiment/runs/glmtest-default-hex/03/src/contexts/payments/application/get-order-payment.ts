import { ForbiddenError, NotFoundError } from '../../../shared/errors';
import { requireUuid } from '../../../shared/validation';
import { Actor } from '../../users/domain/user';
import { OrderPaymentPort, PayableOrderStatus, PaymentRepository } from '../domain/ports';
import { Payment } from '../domain/payment';

export interface PaymentView {
  payment: Payment;
  orderStatus: PayableOrderStatus;
}

/** Use case: view the payment attached to an order (owner or administrator). */
export class GetOrderPayment {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly orders: OrderPaymentPort,
  ) {}

  async execute(actor: Actor, orderId: unknown): Promise<PaymentView> {
    const id = requireUuid(orderId, 'orderId');
    const order = await this.orders.getOrder(id);
    if (!order) {
      throw new NotFoundError('order not found');
    }
    if (actor.role !== 'admin' && order.userId !== actor.userId) {
      throw new ForbiddenError('access to the order is denied');
    }
    const payment = await this.payments.findByOrderId(id);
    if (!payment) {
      throw new NotFoundError('payment not found');
    }
    return { payment, orderStatus: order.status };
  }
}
