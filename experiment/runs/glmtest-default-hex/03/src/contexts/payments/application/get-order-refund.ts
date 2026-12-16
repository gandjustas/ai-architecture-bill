import { ForbiddenError, NotFoundError } from '../../../shared/errors';
import { requireUuid } from '../../../shared/validation';
import { Actor } from '../../users/domain/user';
import { Refund } from '../domain/refund';
import { OrderPaymentPort, PayableOrderStatus, RefundRepository } from '../domain/ports';

export interface RefundView {
  refund: Refund;
  orderStatus: PayableOrderStatus;
}

/** Use case: view the refund attached to an order (owner or administrator). */
export class GetOrderRefund {
  constructor(
    private readonly refunds: RefundRepository,
    private readonly orders: OrderPaymentPort,
  ) {}

  async execute(actor: Actor, orderId: unknown): Promise<RefundView> {
    const id = requireUuid(orderId, 'orderId');
    const order = await this.orders.getOrder(id);
    if (!order) {
      throw new NotFoundError('order not found');
    }
    if (actor.role !== 'admin' && order.userId !== actor.userId) {
      throw new ForbiddenError('access to the order is denied');
    }
    const refund = await this.refunds.findByOrderId(id);
    if (!refund) {
      throw new NotFoundError('refund not found');
    }
    return { refund, orderStatus: order.status };
  }
}
