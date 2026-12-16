import { randomUUID } from 'node:crypto';
import { ConflictError } from '../../../../shared/domain/errors';
import { toMajorUnits } from '../../../../shared/domain/money';
import { Payment } from '../../domain/payment';
import { Refund } from '../../domain/refund';
import { PaymentGateway } from '../ports/payment-gateway';
import { PaymentRepository } from '../ports/payment-repository';
import { PayPalGateway } from '../ports/paypal-gateway';
import { RefundRepository } from '../ports/refund-repository';

export class RefundOrderPayment {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly refunds: RefundRepository,
    private readonly cardGateway: PaymentGateway,
    private readonly paypalGateway: PayPalGateway
  ) {}

  /** Returns the total refunded amount in kopecks; 0 when there is nothing to refund. */
  async execute(input: { orderId: string; reason: string }): Promise<number> {
    const succeeded = (await this.payments.listByOrder(input.orderId)).filter(
      (payment) => payment.status === 'succeeded'
    );

    let refundedKopecks = 0;
    for (const payment of succeeded) {
      const existing = await this.refunds.listByPayment(payment.id);
      if (existing.some((refund) => refund.status === 'succeeded')) {
        continue;
      }
      const outcome = await this.refundViaProvider(payment);
      const refund: Refund = {
        id: randomUUID(),
        paymentId: payment.id,
        amountKopecks: payment.amountKopecks,
        currency: payment.currency,
        reason: input.reason,
        status: outcome.approved ? 'succeeded' : 'failed',
        createdAt: new Date(),
      };
      await this.refunds.add(refund);
      if (!outcome.approved) {
        throw new ConflictError(
          `Refund declined: ${outcome.declineReason ?? 'unknown reason'}`
        );
      }
      refundedKopecks += payment.amountKopecks;
    }
    return refundedKopecks;
  }

  private async refundViaProvider(
    payment: Payment
  ): Promise<{ approved: boolean; declineReason?: string }> {
    if (!payment.providerReference) {
      throw new ConflictError('Payment has no provider reference, cannot refund');
    }
    if (payment.method === 'card') {
      return this.cardGateway.refund({
        transactionId: payment.providerReference,
        amountKopecks: payment.amountKopecks,
        currency: payment.currency,
      });
    }
    return this.paypalGateway.refundPayment({
      saleId: payment.providerReference,
      amount: toMajorUnits(payment.amountKopecks),
      currency: payment.currency,
    });
  }
}
