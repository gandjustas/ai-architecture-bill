import { Clock, IdGenerator, TransactionManager } from '../../shared/application/ports';
import { conflict } from '../../shared/domain/errors';
import { PaymentMethod } from '../domain/payment';
import { PaymentRepository, RefundRepository } from '../domain/payment-repository';
import { Refund } from '../domain/refund';
import { CardPaymentGateway, PayPalPort, RefundResult } from './ports';
import { RefundApi, RefundInfo } from './refund-api';

type RefundProvider = (transactionId: string, amountKopecks: number, reference: string) => Promise<RefundResult>;

/** Refunds the successful payment of an order via the provider it was paid with. */
export class RefundOrderPayment implements RefundApi {
  private readonly providers: Record<PaymentMethod, RefundProvider>;

  constructor(
    private readonly payments: PaymentRepository,
    private readonly refunds: RefundRepository,
    cardGateway: CardPaymentGateway,
    paypal: PayPalPort,
    private readonly tx: TransactionManager,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {
    this.providers = {
      card: (id, amount, ref) => cardGateway.refund(id, amount, ref),
      paypal: (id, amount, ref) => paypal.refund(id, amount, ref),
    };
  }

  refundOrder(orderId: string, reason: string): Promise<RefundInfo> {
    return this.tx.run(async () => {
      const paid = (await this.payments.listByOrder(orderId)).find((p) => p.status === 'succeeded');
      if (!paid) throw conflict('order has no successful payment to refund');
      const payment = (await this.payments.findByIdForUpdate(paid.id))!;
      payment.assertRefundable();

      const refundId = this.ids.next();
      const result = await this.providers[payment.method](payment.transactionId!, payment.amountKopecks, refundId);
      if (!result.approved) throw conflict(`refund declined by ${payment.method} provider: ${result.reason}`);

      const now = this.clock.now();
      const refund = Refund.create({
        id: refundId,
        paymentId: payment.id,
        orderId,
        method: payment.method,
        amountKopecks: payment.amountKopecks,
        providerRefundId: result.refundId,
        reason,
        createdAt: now,
      });
      payment.markRefunded(now);
      await this.payments.save(payment);
      await this.refunds.save(refund);
      return { refundId: refund.id, paymentId: payment.id, method: payment.method, amountKopecks: refund.amountKopecks };
    });
  }
}
