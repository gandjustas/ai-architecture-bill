import { randomUUID } from 'node:crypto';
import { ConflictError } from '../../../../shared/domain/errors';
import { Refund, refundedAmount } from '../../domain/refund';
import { ProviderRefunder } from '../provider-refunder';
import { PaymentRepository } from '../ports/payment-repository';
import { RefundRepository } from '../ports/refund-repository';

export class RefundOrderPayment {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly refunds: RefundRepository,
    private readonly provider: ProviderRefunder
  ) {}

  /** Refunds everything not yet refunded; returns the total refunded amount, 0 if nothing to refund. */
  async execute(input: { orderId: string; reason: string }): Promise<number> {
    const succeeded = (await this.payments.listByOrder(input.orderId)).filter(
      (payment) => payment.status === 'succeeded'
    );

    let refundedKopecks = 0;
    for (const payment of succeeded) {
      const alreadyRefunded = refundedAmount(await this.refunds.listByPayment(payment.id));
      const refundable = payment.amountKopecks - alreadyRefunded;
      if (refundable <= 0) {
        continue;
      }
      const outcome = await this.provider.refund(payment, refundable);
      const refund: Refund = {
        id: randomUUID(),
        paymentId: payment.id,
        amountKopecks: refundable,
        currency: payment.currency,
        reason: input.reason,
        status: outcome.approved ? 'succeeded' : 'failed',
        createdAt: new Date(),
      };
      await this.refunds.add(refund);
      if (!outcome.approved) {
        throw new ConflictError(`Refund declined: ${outcome.declineReason ?? 'unknown reason'}`);
      }
      refundedKopecks += refundable;
    }
    return refundedKopecks;
  }
}
