import { randomUUID } from 'node:crypto';
import { Refund } from '../domain/refund';
import {
  CardPaymentGateway,
  PaymentRepository,
  PaypalGateway,
  RefundRepository,
} from '../domain/ports';

/**
 * Use case: refund every successful payment of an order. Each payment is
 * returned through the provider it was paid with (card -> card gateway,
 * PayPal -> PayPal gateway), in its own amount and currency, carrying the
 * cancellation reason. Already refunded payments are skipped, so the
 * operation is idempotent and a retry after a partial failure re-runs only
 * the failed refunds.
 *
 * Returns true when every successful payment has a successful refund, false
 * when there was nothing to refund or any refund failed.
 */
export class RefundOrderPayment {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly refunds: RefundRepository,
    private readonly cardGateway: CardPaymentGateway,
    private readonly paypalGateway: PaypalGateway,
  ) {}

  async execute(orderId: string, reason: string): Promise<boolean> {
    const succeededPayments = await this.payments.listSucceededByOrderId(orderId);
    if (succeededPayments.length === 0) {
      return false; // nothing to refund
    }

    const existingRefunds = await this.refunds.listByOrderId(orderId);
    const refundedPaymentIds = new Set(
      existingRefunds
        .filter((refund) => refund.status === 'succeeded')
        .map((refund) => refund.paymentId),
    );

    let allRefunded = true;
    for (const payment of succeededPayments) {
      if (refundedPaymentIds.has(payment.id)) {
        continue; // already refunded, never return the money twice
      }
      if (!payment.transactionId) {
        allRefunded = false; // cannot reference the charge at the gateway
        continue;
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
        operationId: randomUUID(), // a cancellation refund is a single-operation refund
        orderId,
        paymentId: payment.id,
        method: payment.method,
        status: result.status,
        amountMinorUnits: payment.amountMinorUnits,
        currency: payment.currency,
        reference: result.status === 'succeeded' ? result.refundId : null,
        failureReason: result.status === 'failed' ? result.reason : null,
        reason,
        items: null, // whole-order refund: every item goes back
        createdAt: new Date(),
      };
      await this.refunds.save(refund);
      if (result.status !== 'succeeded') {
        allRefunded = false;
      }
    }
    return allRefunded;
  }
}
