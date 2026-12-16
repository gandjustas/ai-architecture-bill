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
    const payment = await this.payments.findSuccessfulByOrder(orderId);
    if (!payment) {
      throw new ConflictError('order has no successful payment to refund');
    }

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
    await this.transactor.run(async () => {
      await this.refunds.create(refund);
    });

    if (!approved) {
      throw new ConflictError('refund was declined by the gateway');
    }
    return { refundedKopecks: payment.amountKopecks };
  }
}
