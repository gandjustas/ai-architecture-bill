import { randomUUID } from 'node:crypto';
import { Refund } from '../domain/refund';
import {
  CardPaymentGateway,
  PaymentRepository,
  PaypalGateway,
  RefundRepository,
} from '../domain/ports';

/**
 * Use case: refund the successful payment of an order through the same
 * provider the order was paid with (card -> card gateway, PayPal -> PayPal
 * gateway) and in the same currency the payment was made in. The refund
 * records the cancellation reason it was triggered by. The refund attempt is
 * recorded either way.
 *
 * Returns true when money was returned (or a successful refund already
 * exists), false when there is nothing to refund or the gateway declined.
 */
export class RefundOrderPayment {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly refunds: RefundRepository,
    private readonly cardGateway: CardPaymentGateway,
    private readonly paypalGateway: PaypalGateway,
  ) {}

  async execute(orderId: string, reason: string): Promise<boolean> {
    const existing = await this.refunds.findByOrderId(orderId);
    if (existing && existing.status === 'succeeded') {
      return true; // already refunded, never charge the customer twice
    }

    const payment = await this.payments.findSucceededByOrderId(orderId);
    if (!payment || !payment.transactionId) {
      return false; // nothing to refund
    }

    const result =
      payment.method === 'card'
        ? await this.cardGateway.refund({
            orderId,
            transactionId: payment.transactionId,
            amountMinorUnits: payment.amountMinorUnits,
            currency: payment.currency,
          })
        : await this.paypalGateway.refund({
            orderId,
            captureId: payment.transactionId,
            amountMinorUnits: payment.amountMinorUnits,
            currency: payment.currency,
          });

    const refund: Refund = {
      id: randomUUID(),
      orderId,
      paymentId: payment.id,
      method: payment.method,
      status: result.status,
      amountMinorUnits: payment.amountMinorUnits,
      currency: payment.currency,
      reference: result.status === 'succeeded' ? result.refundId : null,
      failureReason: result.status === 'failed' ? result.reason : null,
      reason,
      createdAt: new Date(),
    };
    await this.refunds.save(refund);
    return result.status === 'succeeded';
  }
}
