import { RefundOrderPayment } from '../../payments/application/refundOrderPayment';
import { RefundPort } from '../application/ports';

/** Adapts the payments context's use case to the port declared by the orders context. */
export class PaymentsAdapter implements RefundPort {
  constructor(private readonly refundOrderPayment: RefundOrderPayment) {}

  refundOrder(orderId: string, reason: string): Promise<{ refundedKopecks: number }> {
    return this.refundOrderPayment.execute(orderId, reason);
  }
}
