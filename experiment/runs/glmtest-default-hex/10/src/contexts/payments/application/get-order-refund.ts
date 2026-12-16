import { ForbiddenError, NotFoundError } from '../../../shared/errors';
import { requireUuid } from '../../../shared/validation';
import { AccessPolicy } from '../../users/domain/access-policy';
import { Actor } from '../../users/domain/user';
import { Refund } from '../domain/refund';
import { OrderPaymentPort, PayableOrderStatus, RefundRepository } from '../domain/ports';

export interface RefundListView {
  refunds: Refund[];
  refundedMinorUnits: number;
  orderStatus: PayableOrderStatus;
}

/** Use case: view the refunds of an order (owner, support or administrator). */
export class GetOrderRefund {
  constructor(
    private readonly refunds: RefundRepository,
    private readonly orders: OrderPaymentPort,
    private readonly policy: AccessPolicy,
  ) {}

  async execute(actor: Actor, orderId: unknown): Promise<RefundListView> {
    const id = requireUuid(orderId, 'orderId');
    const order = await this.orders.getOrder(id);
    if (!order) {
      throw new NotFoundError('order not found');
    }
    if (order.userId !== actor.userId && !this.policy.canViewAnyPayment(actor, order.deliveryRegion)) {
      throw new ForbiddenError('access to the order is denied');
    }
    const refunds = await this.refunds.listByOrderId(id);
    if (refunds.length === 0) {
      throw new NotFoundError('refund not found');
    }
    const refundedMinorUnits = refunds
      .filter((refund) => refund.status === 'succeeded')
      .reduce((sum, refund) => sum + refund.amountMinorUnits, 0);
    return { refunds, refundedMinorUnits, orderStatus: order.status };
  }
}
