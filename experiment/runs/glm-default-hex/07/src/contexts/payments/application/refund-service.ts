import { ConflictError } from '../../../shared/domain/errors';
import { IdGenerator } from '../../../shared/domain/id-generator';
import { Payment } from '../domain/payment';
import { Refund } from '../domain/refund';
import { PaymentDeclinedError, RefundNotPossibleError } from '../domain/errors';
import { PaymentRepository } from '../domain/payment-repository';
import { RefundRepository } from '../domain/refund-repository';
import { RefundApi, RefundOutcome } from './refund-api';
import { CardGateway, PaypalGateway } from './ports/payment-gateway';

/**
 * Application service exposed to other contexts: refunds the successful
 * payment of an order via the provider the payment originally went through,
 * in the payment's (== the order's) currency.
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
    const payment = await this.payments.findSucceededByOrder(orderId);
    if (!payment) {
      throw new RefundNotPossibleError('Order has no successful payment to refund');
    }

    const existing = await this.refunds.findByPaymentId(payment.id);
    if (existing) {
      throw new ConflictError(
        existing.status === 'succeeded'
          ? 'Order has already been refunded'
          : 'A refund is already in progress',
      );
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
      throw error;
    }

    await this.refunds.save(refund);
    return {
      refundId: refund.id,
      amountMinor: refund.amountMinor,
      currency: refund.currency,
      method: refund.method,
    };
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
