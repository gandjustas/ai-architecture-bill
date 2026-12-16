import { randomUUID } from 'node:crypto';
import { ConflictError, ValidationError } from '../../../shared/errors';
import { Transactor } from '../../../shared/transaction';
import { Payment } from '../domain/payment';
import { Refund } from '../domain/refund';
import { CardPaymentGateway, PaymentRepository, PaypalGateway, RefundRepository } from './ports';

/**
 * Refunds a given amount without cancelling the order, distributing it across
 * the order's successful payments (oldest first), each via its own provider.
 */
export class RefundOrderAmount {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly refunds: RefundRepository,
    private readonly cardGateway: CardPaymentGateway,
    private readonly paypalGateway: PaypalGateway,
    private readonly transactor: Transactor,
  ) {}

  async execute(
    orderId: string,
    amountKopecks: number,
    reason: string,
  ): Promise<{ refundedKopecks: number }> {
    if (!Number.isSafeInteger(amountKopecks) || amountKopecks <= 0) {
      throw new ValidationError('refund amount must be a positive integer');
    }
    return this.transactor.run(async () => {
      const successful = await this.payments.listSuccessfulByOrder(orderId);
      const priorRefunds = await this.refunds.listByOrder(orderId);
      const refundedByPayment = new Map<string, number>();
      let refundedTotal = 0;
      for (const refund of priorRefunds) {
        if (refund.status !== 'succeeded') continue;
        refundedTotal += refund.amountKopecks;
        refundedByPayment.set(
          refund.paymentId,
          (refundedByPayment.get(refund.paymentId) ?? 0) + refund.amountKopecks,
        );
      }
      const paidTotal = successful.reduce((sum, p) => sum + p.amountKopecks, 0);
      if (amountKopecks > paidTotal - refundedTotal) {
        throw new ConflictError('refund exceeds the paid amount');
      }

      let remaining = amountKopecks;
      for (const payment of successful) {
        if (remaining === 0) break;
        const capacity = payment.amountKopecks - (refundedByPayment.get(payment.id) ?? 0);
        if (capacity <= 0) continue;
        const portion = Math.min(remaining, capacity);
        const approved = await this.refundViaProvider(payment, portion);
        const refund: Refund = {
          id: randomUUID(),
          paymentId: payment.id,
          amountKopecks: portion,
          currency: payment.currency,
          reason,
          status: approved ? 'succeeded' : 'failed',
          createdAt: new Date(),
        };
        await this.refunds.create(refund);
        if (!approved) {
          throw new ConflictError('refund was declined by the gateway');
        }
        remaining -= portion;
      }
      return { refundedKopecks: amountKopecks };
    });
  }

  private async refundViaProvider(payment: Payment, amountKopecks: number): Promise<boolean> {
    if (payment.method === 'card') {
      const { approved } = await this.cardGateway.refund({
        transactionId: payment.providerRef,
        amountKopecks,
        currency: payment.currency,
      });
      return approved;
    }
    const { state } = await this.paypalGateway.refundPayment({
      paypalPaymentId: payment.providerRef,
      amountKopecks,
      currency: payment.currency,
    });
    return state === 'refunded';
  }
}
