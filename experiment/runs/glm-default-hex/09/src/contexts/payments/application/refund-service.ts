import { ConflictError } from '../../../shared/domain/errors';
import { IdGenerator } from '../../../shared/domain/id-generator';
import { MinorUnits } from '../../../shared/domain/money';
import { Payment } from '../domain/payment';
import { Refund } from '../domain/refund';
import { PaymentDeclinedError, RefundNotPossibleError } from '../domain/errors';
import { PaymentRepository } from '../domain/payment-repository';
import { RefundRepository } from '../domain/refund-repository';
import { RefundApi, RefundOutcome, RefundPart } from './refund-api';
import { CardGateway, PaypalGateway } from './ports/payment-gateway';

/**
 * Application service exposed to other contexts: refunds ALL successful
 * payments of an order, each via the provider the payment originally went
 * through, in the order's currency, with the cancellation reason attached.
 * Payments already refunded in earlier attempts are skipped (retry-safe).
 */
export class RefundService implements RefundApi {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly refunds: RefundRepository,
    private readonly cardGateway: CardGateway,
    private readonly paypalGateway: PaypalGateway,
    private readonly ids: IdGenerator,
  ) {}

  async refundOrderPayment(orderId: string, reason: string): Promise<RefundOutcome> {
    const payments = await this.payments.listSucceededByOrder(orderId);
    if (payments.length === 0) {
      throw new RefundNotPossibleError('Order has no successful payments to refund');
    }

    const parts: RefundPart[] = [];
    let totalMinor: MinorUnits = 0;
    for (const payment of payments) {
      const existing = await this.refunds.findByPaymentId(payment.id);
      if (existing && existing.status === 'succeeded') {
        continue; // already refunded in an earlier attempt — retry-safe
      }
      if (existing) {
        throw new ConflictError('A refund is already in progress');
      }

      const refund = Refund.create({
        id: this.ids.next(),
        paymentId: payment.id,
        orderId: payment.orderId,
        userId: payment.userId,
        method: payment.method,
        currency: payment.currency,
        amountMinor: payment.amountMinor,
        reason,
        createdAt: new Date(),
      });
      // The unique(payment_id) constraint also guards against concurrent refunds.
      await this.refunds.save(refund);

      try {
        const outcome = await this.refundWithProvider(payment);
        refund.markSucceeded(outcome.refundTransactionId);
      } catch (error) {
        if (error instanceof PaymentDeclinedError) {
          refund.markFailed(error.message);
          await this.refunds.save(refund);
        }
        // Abort: already refunded parts stay refunded; the rest can be
        // retried with a new cancellation attempt.
        throw error;
      }
      await this.refunds.save(refund);
      parts.push({
        refundId: refund.id,
        paymentId: refund.paymentId,
        method: refund.method,
        amountMinor: refund.amountMinor,
      });
      totalMinor += refund.amountMinor;
    }

    if (parts.length === 0) {
      throw new ConflictError('Order has already been refunded');
    }
    return { totalMinor, currency: payments[0].currency, refunds: parts };
  }

  private refundWithProvider(payment: Payment): Promise<{ refundTransactionId: string }> {
    if (payment.method === 'card') {
      return this.cardGateway.refund({
        transactionId: payment.gatewayTransactionId ?? '',
        currency: payment.currency,
        amountMinor: payment.amountMinor,
      });
    }
    return this.paypalGateway.refund({ captureTransactionId: payment.gatewayTransactionId ?? '' });
  }
}
