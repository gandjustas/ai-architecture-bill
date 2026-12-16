import { RefundOrderAmount } from '../../payments/application/refundOrderAmount';
import { RefundOrderPayment } from '../../payments/application/refundOrderPayment';
import { RefundPort } from '../application/ports';

/** Adapts the payments context's use cases to the port declared by the orders context. */
export class PaymentsAdapter implements RefundPort {
  constructor(
    private readonly refundOrderPayment: RefundOrderPayment,
    private readonly refundOrderAmount: RefundOrderAmount,
  ) {}

  refundOrder(orderId: string, reason: string): Promise<{ refundedKopecks: number }> {
    return this.refundOrderPayment.execute(orderId, reason);
  }

  refundAmount(
    orderId: string,
    amountKopecks: number,
    reason: string,
  ): Promise<{ refundedKopecks: number }> {
    return this.refundOrderAmount.execute(orderId, amountKopecks, reason);
  }
}
