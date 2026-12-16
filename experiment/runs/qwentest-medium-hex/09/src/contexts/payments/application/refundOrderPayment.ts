import { randomUUID } from 'node:crypto';
import { ConflictError } from '../../../shared/errors';
import { Transactor } from '../../../shared/transaction';
import { Refund } from '../domain/refund';
import { CardPaymentGateway, PaymentRepository, PaypalGateway, RefundRepository } from './ports';

export class RefundOrderPayment {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly refunds: RefundRepository,
    private readonly cardGateway: CardPaymentGateway,
    private readonly paypalGateway: PaypalGateway,
    private readonly transactor: Transactor,
  ) {}

  async execute(orderId: string, reason: string): Promise<{ refundedKopecks: number }> {
    return this.transactor.run(async () => {
      const successful = await this.payments.listSuccessfulByOrder(orderId);
      let refundedKopecks = 0;
      for (const payment of successful) {
        const approved =
          payment.method === 'card'
            ? (
                await this.cardGateway.refund({
                  transactionId: payment.providerRef,
                  amountKopecks: payment.amountKopecks,
                  currency: payment.currency,
                })
              ).approved
            : (
                await this.paypalGateway.refundPayment({
                  paypalPaymentId: payment.providerRef,
                  amountKopecks: payment.amountKopecks,
                  currency: payment.currency,
                })
              ).state === 'refunded';

        const refund: Refund = {
          id: randomUUID(),
          paymentId: payment.id,
          amountKopecks: payment.amountKopecks,
          currency: payment.currency,
          reason,
          status: approved ? 'succeeded' : 'failed',
          createdAt: new Date(),
        };
        await this.refunds.create(refund);
        if (!approved) {
          throw new ConflictError('refund was declined by the gateway');
        }
        refundedKopecks += payment.amountKopecks;
      }
      return { refundedKopecks };
    });
  }
}
