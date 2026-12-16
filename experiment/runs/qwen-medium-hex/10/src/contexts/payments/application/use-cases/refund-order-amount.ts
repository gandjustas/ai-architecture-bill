import { randomUUID } from 'node:crypto';
import { ConflictError, ValidationError } from '../../../../shared/domain/errors';
import { Refund, refundedAmount } from '../../domain/refund';
import { ProviderRefunder } from '../provider-refunder';
import { PaymentRepository } from '../ports/payment-repository';
import { RefundRepository } from '../ports/refund-repository';

export class RefundOrderAmount {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly refunds: RefundRepository,
    private readonly provider: ProviderRefunder
  ) {}

  /** Distributes the amount across successful payments (oldest first); never refunds more than was paid. */
  async execute(input: { orderId: string; amountKopecks: number; reason: string }): Promise<number> {
    if (!Number.isSafeInteger(input.amountKopecks) || input.amountKopecks <= 0) {
      throw new ValidationError('Refund amount must be a positive integer');
    }
    const succeeded = (await this.payments.listByOrder(input.orderId))
      .filter((payment) => payment.status === 'succeeded')
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());

    const refundableByPayment = new Map<string, number>();
    let totalRefundable = 0;
    for (const payment of succeeded) {
      const refunded = refundedAmount(await this.refunds.listByPayment(payment.id));
      const refundable = payment.amountKopecks - refunded;
      refundableByPayment.set(payment.id, refundable);
      totalRefundable += refundable;
    }
    if (input.amountKopecks > totalRefundable) {
      throw new ConflictError(
        `Refund exceeds the refundable paid amount of ${totalRefundable} kopecks`
      );
    }

    let remaining = input.amountKopecks;
    for (const payment of succeeded) {
      if (remaining === 0) {
        break;
      }
      const refundable = refundableByPayment.get(payment.id) ?? 0;
      if (refundable <= 0) {
        continue;
      }
      const portion = Math.min(remaining, refundable);
      const outcome = await this.provider.refund(payment, portion);
      const refund: Refund = {
        id: randomUUID(),
        paymentId: payment.id,
        amountKopecks: portion,
        currency: payment.currency,
        reason: input.reason,
        status: outcome.approved ? 'succeeded' : 'failed',
        createdAt: new Date(),
      };
      await this.refunds.add(refund);
      if (!outcome.approved) {
        throw new ConflictError(`Refund declined: ${outcome.declineReason ?? 'unknown reason'}`);
      }
      remaining -= portion;
    }
    return input.amountKopecks - remaining;
  }
}
