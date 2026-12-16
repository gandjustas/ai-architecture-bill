import { ForbiddenError, NotFoundError } from '../../../shared/errors';
import { requireUuid } from '../../../shared/validation';
import { AccessPolicy } from '../../users/domain/access-policy';
import { Actor } from '../../users/domain/user';
import { OrderPaymentPort, PayableOrderStatus, PaymentRepository } from '../domain/ports';
import { Payment } from '../domain/payment';

export interface PaymentListView {
  payments: Payment[];
  paidMinorUnits: number;
  totalMinorUnits: number;
  orderStatus: PayableOrderStatus;
}

/** Use case: view all payment attempts of an order (owner, support or admin). */
export class GetOrderPayment {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly orders: OrderPaymentPort,
    private readonly policy: AccessPolicy,
  ) {}

  async execute(actor: Actor, orderId: unknown): Promise<PaymentListView> {
    const id = requireUuid(orderId, 'orderId');
    const order = await this.orders.getOrder(id);
    if (!order) {
      throw new NotFoundError('order not found');
    }
    if (order.userId !== actor.userId && !this.policy.canViewAnyPayment(actor, order.deliveryRegion)) {
      throw new ForbiddenError('access to the order is denied');
    }
    const payments = await this.payments.listByOrderId(id);
    const paidMinorUnits = payments
      .filter((payment) => payment.status === 'succeeded')
      .reduce((sum, payment) => sum + payment.amountMinorUnits, 0);
    return {
      payments,
      paidMinorUnits,
      totalMinorUnits: order.totalMinorUnits,
      orderStatus: order.status,
    };
  }
}
