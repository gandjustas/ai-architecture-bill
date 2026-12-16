import { Clock, IdGenerator, TransactionManager } from '../../shared/application/ports';
import { Actor, canInRegion } from '../../shared/domain/actor';
import { conflict, forbidden, validation } from '../../shared/domain/errors';
import { PaymentMethod } from '../domain/payment';
import { PaymentRepository, RefundRepository } from '../domain/payment-repository';
import { Refund } from '../domain/refund';
import { CardPaymentGateway, Money, OrdersPort, PayPalPort, RefundResult } from './ports';
import { OrderRefundInfo, RefundApi, RefundInfo } from './refund-api';

type RefundProvider = (transactionId: string, money: Money, reference: string) => Promise<RefundResult>;

/** Refunds all successful payments of an order, each via the provider it was made with. */
export class RefundOrderPayment implements RefundApi {
  private readonly providers: Record<PaymentMethod, RefundProvider>;

  constructor(
    private readonly payments: PaymentRepository,
    private readonly refunds: RefundRepository,
    private readonly orders: Pick<OrdersPort, 'getOrderAccess'>,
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

  refundOrder(orderId: string, reason: string, requestedBy: Actor): Promise<OrderRefundInfo> {
    if (!reason.trim()) throw validation('refund reason is required');
    return this.tx.run(async () => {
      const access = await this.orders.getOrderAccess(orderId);
      const isOwner = access?.customerId === requestedBy.userId;
      if (!isOwner && !canInRegion(requestedBy, 'payments.refund', access?.region ?? null)) {
        throw forbidden('permission "payments.refund" for the order region required');
      }
      const paid = (await this.payments.listByOrder(orderId)).filter((p) => p.status === 'succeeded');
      if (paid.length === 0) throw conflict('order has no successful payment to refund');
      const refunds: RefundInfo[] = [];
      for (const { id } of paid) refunds.push(await this.refundPayment(id, orderId, reason));
      return {
        refunds,
        totalKopecks: refunds.reduce((sum, r) => sum + r.amountKopecks, 0),
        currency: refunds[0].currency,
        reason,
      };
    });
  }

  private async refundPayment(paymentId: string, orderId: string, reason: string): Promise<RefundInfo> {
    const payment = (await this.payments.findByIdForUpdate(paymentId))!;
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
  }
}
