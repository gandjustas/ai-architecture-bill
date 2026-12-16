import { Clock, IdGenerator, TransactionManager } from '../../shared/application/ports';
import { Actor, canInRegion } from '../../shared/domain/actor';
import { businessRule, conflict, forbidden, validation } from '../../shared/domain/errors';
import { assertPositiveInt, formatMoney } from '../../shared/domain/money';
import { Payment, PaymentMethod } from '../domain/payment';
import { PaymentRepository, RefundRepository } from '../domain/payment-repository';
import { Refund } from '../domain/refund';
import { CardPaymentGateway, Money, OrdersPort, PayPalPort, RefundResult } from './ports';
import { OrderRefundInfo, RefundApi, RefundInfo } from './refund-api';

type RefundProvider = (transactionId: string, money: Money, reference: string) => Promise<RefundResult>;

/**
 * Refunds money of an order through the providers of its successful payments.
 * A refund is spread over the payments oldest first, each up to what is left of it,
 * so a payment may be refunded in several parts.
 */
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
      await this.authorize(orderId, requestedBy, true);
      const payments = await this.lockRefundable(orderId);
      if (payments.length === 0) throw conflict('order has no successful payment to refund');
      return this.spread(orderId, payments, null, reason);
    });
  }

  refundAmount(orderId: string, amountKopecks: number, reason: string, requestedBy: Actor): Promise<OrderRefundInfo> {
    if (!reason.trim()) throw validation('refund reason is required');
    assertPositiveInt(amountKopecks, 'amountKopecks');
    return this.tx.run(async () => {
      await this.authorize(orderId, requestedBy, false);
      const payments = await this.lockRefundable(orderId);
      const available = payments.reduce((sum, p) => sum + p.refundableKopecks, 0);
      if (amountKopecks > available) {
        const currency = payments[0]?.currency ?? 'RUB';
        throw businessRule(
          `refund of ${formatMoney(amountKopecks, currency)} exceeds what is left to refund ${formatMoney(available, currency)}`,
        );
      }
      return this.spread(orderId, payments, amountKopecks, reason);
    });
  }

  /** Owner (only for refunding everything, i.e. self-service cancellation) or staff with payments.refund in the region. */
  private async authorize(orderId: string, requestedBy: Actor, ownerAllowed: boolean): Promise<void> {
    const access = await this.orders.getOrderAccess(orderId);
    const isOwner = ownerAllowed && access?.customerId === requestedBy.userId;
    if (!isOwner && !canInRegion(requestedBy, 'payments.refund', access?.region ?? null)) {
      throw forbidden('permission "payments.refund" for the order region required');
    }
  }

  /** Successful payments with money left to refund, locked, oldest first. */
  private async lockRefundable(orderId: string): Promise<Payment[]> {
    const listed = (await this.payments.listByOrder(orderId)).filter((p) => p.refundableKopecks > 0);
    const locked: Payment[] = [];
    for (const { id } of listed) {
      const payment = (await this.payments.findByIdForUpdate(id))!;
      if (payment.refundableKopecks > 0) locked.push(payment);
    }
    return locked;
  }

  /** Refunds `amount` (null = everything left) over the payments in order. */
  private async spread(orderId: string, payments: Payment[], amount: number | null, reason: string): Promise<OrderRefundInfo> {
    let left = amount ?? Infinity;
    const refunds: RefundInfo[] = [];
    for (const payment of payments) {
      if (left <= 0) break;
      const part = Math.min(left, payment.refundableKopecks);
      refunds.push(await this.refundPayment(payment, orderId, part, reason));
      left -= part;
    }
    return {
      refunds,
      totalKopecks: refunds.reduce((sum, r) => sum + r.amountKopecks, 0),
      currency: payments[0].currency,
      reason,
    };
  }

  private async refundPayment(payment: Payment, orderId: string, amountKopecks: number, reason: string): Promise<RefundInfo> {
    payment.assertRefundable(amountKopecks);
    const refundId = this.ids.next();
    // The refund goes back in the currency of the payment, which is the currency of the order.
    const money = { amountKopecks, currency: payment.currency };
    const result = await this.providers[payment.method](payment.transactionId!, money, refundId);
    if (!result.approved) throw conflict(`refund declined by ${payment.method} provider: ${result.reason}`);

    const now = this.clock.now();
    const refund = Refund.create({
      id: refundId,
      paymentId: payment.id,
      orderId,
      method: payment.method,
      amountKopecks,
      currency: payment.currency,
      providerRefundId: result.refundId,
      reason,
      createdAt: now,
    });
    payment.recordRefund(amountKopecks, now);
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
