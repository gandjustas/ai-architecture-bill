import { Clock, IdGenerator, TransactionManager } from '../../shared/application/ports';
import { Actor, can } from '../../shared/domain/actor';
import { conflict, forbidden, validation } from '../../shared/domain/errors';
import { PaymentMethod } from '../domain/payment';
import { PaymentRepository, RefundRepository } from '../domain/payment-repository';
import { Refund } from '../domain/refund';
import { CardPaymentGateway, Money, OrdersPort, PayPalPort, RefundResult } from './ports';
import { RefundApi, RefundInfo } from './refund-api';

type RefundProvider = (transactionId: string, money: Money, reference: string) => Promise<RefundResult>;

/** Refunds the successful payment of an order via the provider it was paid with. */
export class RefundOrderPayment implements RefundApi {
  private readonly providers: Record<PaymentMethod, RefundProvider>;

  constructor(
    private readonly payments: PaymentRepository,
    private readonly refunds: RefundRepository,
    private readonly orders: Pick<OrdersPort, 'getOrderOwner'>,
    cardGateway: CardPaymentGateway,
    paypal: PayPalPort,
    private readonly tx: TransactionManager,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {
    this.providers = {
      card: (id, money, ref) => cardGateway.refund(id, money, ref),
      paypal: (id, money, ref) => paypal.refund(id, money, ref),
    };
  }

  refundOrder(orderId: string, reason: string, requestedBy: Actor): Promise<RefundInfo> {
    if (!reason.trim()) throw validation('refund reason is required');
    return this.tx.run(async () => {
      const owner = await this.orders.getOrderOwner(orderId);
      if (owner !== requestedBy.userId && !can(requestedBy, 'payments.refund')) {
        throw forbidden('permission "payments.refund" required');
      }
      const paid = (await this.payments.listByOrder(orderId)).find((p) => p.status === 'succeeded');
      if (!paid) throw conflict('order has no successful payment to refund');
      const payment = (await this.payments.findByIdForUpdate(paid.id))!;
      payment.assertRefundable();

      const refundId = this.ids.next();
      // The refund goes back in the currency of the payment, which is the currency of the order.
      const money = { amountKopecks: payment.amountKopecks, currency: payment.currency };
      const result = await this.providers[payment.method](payment.transactionId!, money, refundId);
      if (!result.approved) throw conflict(`refund declined by ${payment.method} provider: ${result.reason}`);

      const now = this.clock.now();
      const refund = Refund.create({
        id: refundId,
        paymentId: payment.id,
        orderId,
        method: payment.method,
        amountKopecks: payment.amountKopecks,
        currency: payment.currency,
        providerRefundId: result.refundId,
        reason,
        createdAt: now,
      });
      payment.markRefunded(now);
      await this.payments.save(payment);
      await this.refunds.save(refund);
      return {
        refundId: refund.id,
        paymentId: payment.id,
        method: payment.method,
        amountKopecks: refund.amountKopecks,
        currency: refund.currency,
        reason: refund.reason,
      };
    });
  }
}
