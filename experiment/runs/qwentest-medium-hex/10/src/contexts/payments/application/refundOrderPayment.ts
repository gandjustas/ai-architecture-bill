import { Transactor } from '../../../shared/transaction';
import { PaymentRepository, RefundRepository } from './ports';
import { RefundOrderAmount } from './refundOrderAmount';

/** Cancellation path: refunds whatever is still unrefunded of the successful payments. */
export class RefundOrderPayment {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly refunds: RefundRepository,
    private readonly refundOrderAmount: RefundOrderAmount,
    private readonly transactor: Transactor,
  ) {}

  async execute(orderId: string, reason: string): Promise<{ refundedKopecks: number }> {
    return this.transactor.run(async () => {
      const successful = await this.payments.listSuccessfulByOrder(orderId);
      const priorRefunds = await this.refunds.listByOrder(orderId);
      const paidTotal = successful.reduce((sum, p) => sum + p.amountKopecks, 0);
      const refundedTotal = priorRefunds
        .filter((r) => r.status === 'succeeded')
        .reduce((sum, r) => sum + r.amountKopecks, 0);
      const remaining = paidTotal - refundedTotal;
      if (remaining <= 0) {
        return { refundedKopecks: 0 };
      }
      return this.refundOrderAmount.execute(orderId, remaining, reason);
    });
  }
}
