import { ConflictError } from '../../../shared/domain/errors';
import { IdGenerator } from '../../../shared/domain/id-generator';
import { MinorUnits, assertMinorUnits } from '../../../shared/domain/money';
import { Payment } from '../domain/payment';
import { Refund } from '../domain/refund';
import { PaymentDeclinedError, RefundNotPossibleError } from '../domain/errors';
import { PaymentRepository } from '../domain/payment-repository';
import { RefundRepository } from '../domain/refund-repository';
import { RefundApi, RefundOutcome, RefundPart } from './refund-api';
import { CardGateway, PaypalGateway } from './ports/payment-gateway';

/**
 * Application service exposed to other contexts: refunds money for an order,
 * distributing it across the order's successful payments (oldest first), each
 * via the provider the payment originally went through, in the order's
 * currency, with the reason attached. Serialized per order — the total
 * refunded can never exceed the total paid.
 */
export class RefundService implements RefundApi {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly refunds: RefundRepository,
    private readonly cardGateway: CardGateway,
    private readonly paypalGateway: PaypalGateway,
    private readonly ids: IdGenerator,
  ) {}

  /** Full refund of all successful payments (used by order cancellation). */
  async refundOrderPayment(orderId: string, reason: string): Promise<RefundOutcome> {
    const payments = await this.payments.listSucceededByOrder(orderId);
    if (payments.length === 0) {
      throw new RefundNotPossibleError('Order has no successful payments to refund');
    }
    const totalPaid = payments.reduce((sum, payment) => sum + payment.amountMinor, 0);
    return this.refundAmountInternal(orderId, totalPaid, reason);
  }

  /** Partial refund of a specific amount (e.g. derived from order items). */
  async refundAmount(
    orderId: string,
    amountMinor: MinorUnits,
    reason: string,
  ): Promise<RefundOutcome> {
    assertMinorUnits(amountMinor, 'amountMinor');
    if (amountMinor <= 0) {
      throw new ConflictError('Refund amount must be positive');
    }
    return this.refundAmountInternal(orderId, amountMinor, reason);
  }

  private async refundAmountInternal(
    orderId: string,
    amountMinor: MinorUnits,
    reason: string,
  ): Promise<RefundOutcome> {
    const payments = await this.payments.listSucceededByOrder(orderId);
    if (payments.length === 0) {
      throw new RefundNotPossibleError('Order has no successful payments to refund');
    }

    // Serialized per order: refunds and payment confirmations cannot race,
    // and the total refunded can never exceed the total paid.
    return this.payments.withOrderPaymentLock(orderId, async () => {
      const totalPaid = payments.reduce((sum, payment) => sum + payment.amountMinor, 0);
      const alreadyRefunded = await this.refunds.sumRefundedMinorByOrder(orderId);
      const refundable = totalPaid - alreadyRefunded;
      if (refundable <= 0) {
        throw new ConflictError('Order has already been refunded');
      }
      if (amountMinor > refundable) {
        throw new ConflictError(
          `Refund amount ${amountMinor} minor exceeds the refundable ${refundable} minor units ` +
            `(paid ${totalPaid}, already refunded ${alreadyRefunded})`,
          { amountMinor, refundable, totalPaid, alreadyRefunded },
        );
      }

      const parts: RefundPart[] = [];
      let left = amountMinor;
      for (const payment of payments) {
        if (left === 0) {
          break;
        }
        const refundedForPayment = await this.refunds.sumRefundedMinorByPaymentId(payment.id);
        const available = payment.amountMinor - refundedForPayment;
        if (available <= 0) {
          continue; // this payment is fully refunded already
        }
        const take = Math.min(available, left);

        const refund = Refund.create({
          id: this.ids.next(),
          paymentId: payment.id,
          orderId: payment.orderId,
          userId: payment.userId,
          method: payment.method,
          currency: payment.currency,
          amountMinor: take,
          reason,
          createdAt: new Date(),
        });
        await this.refunds.save(refund);
        try {
          const outcome = await this.refundWithProvider(payment, take);
          refund.markSucceeded(outcome.refundTransactionId);
        } catch (error) {
          if (error instanceof PaymentDeclinedError) {
            refund.markFailed(error.message);
            await this.refunds.save(refund);
          }
          // Abort: completed parts stay refunded; a retry skips them.
          throw error;
        }
        await this.refunds.save(refund);
        parts.push({
          refundId: refund.id,
          paymentId: refund.paymentId,
          method: refund.method,
          amountMinor: refund.amountMinor,
        });
        left -= take;
      }

      // Cannot happen after the refundable check (protected by the lock).
      if (left > 0) {
        throw new ConflictError('Not enough paid amount to refund the requested sum');
      }
      return { totalMinor: amountMinor, currency: payments[0].currency, refunds: parts };
    });
  }

  private refundWithProvider(
    payment: Payment,
    amountMinor: MinorUnits,
  ): Promise<{ refundTransactionId: string }> {
    if (payment.method === 'card') {
      return this.cardGateway.refund({
        transactionId: payment.gatewayTransactionId ?? '',
        currency: payment.currency,
        amountMinor,
      });
    }
    return this.paypalGateway.refund({ captureTransactionId: payment.gatewayTransactionId ?? '' });
  }
}
