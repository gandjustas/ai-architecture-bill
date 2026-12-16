import { Actor } from '../../shared/domain/actor';
import { RefundApi } from '../../payments/application/refund-api';
import { PaymentRefundPort } from '../application/ports';

/** Adapts the payments context's published refund API to the orders port. */
export class PaymentsRefundAdapter implements PaymentRefundPort {
  constructor(private readonly refunds: RefundApi) {}

  async refundOrder(orderId: string, reason: string, requestedBy: Actor) {
    const r = await this.refunds.refundOrder(orderId, reason, requestedBy);
    return { refundId: r.refundId, method: r.method, amountKopecks: r.amountKopecks, currency: r.currency, reason: r.reason };
  }
}
