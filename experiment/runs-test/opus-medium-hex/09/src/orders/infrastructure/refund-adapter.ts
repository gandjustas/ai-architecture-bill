import { RefundApi } from '../../payments/application/refund-api';
import { Actor } from '../../shared/domain/actor';
import { OrderRefund, PaymentRefundPort } from '../application/ports';

/** Adapts the payments context's published refund API to the orders port. */
export class PaymentsRefundAdapter implements PaymentRefundPort {
  constructor(private readonly refunds: RefundApi) {}

  async refundOrder(orderId: string, reason: string, requestedBy: Actor): Promise<OrderRefund> {
    const r = await this.refunds.refundOrder(orderId, reason, requestedBy);
    return {
      refunds: r.refunds.map((x) => ({ refundId: x.refundId, paymentId: x.paymentId, method: x.method, amountKopecks: x.amountKopecks })),
      totalKopecks: r.totalKopecks,
      currency: r.currency,
      reason: r.reason,
    };
  }
}
