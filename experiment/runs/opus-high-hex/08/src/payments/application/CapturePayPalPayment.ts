import type { Principal } from '../../shared/application/Principal';
import type { Clock, EventPublisher, TransactionManager } from '../../shared/application/ports';
import { Money } from '../../shared/domain/Money';
import { PaymentNotCapturableError, PaymentNotFoundError, PaymentNotPendingError, PayPalNotApprovedError } from '../domain/errors';
import type { PaymentRepository } from '../domain/PaymentRepository';
import { payableNow, publishPaymentSucceeded } from './common';
import { toPaymentDto, type PaymentDto } from './dto';
import type { OrderGateway, PayPalGateway } from './ports';

/**
 * Второй шаг оплаты через PayPal: покупатель подтвердил оплату на стороне PayPal
 * и вернулся в магазин — списываем деньги и отмечаем заказ оплаченным.
 *
 * Блокировки берутся в том же порядке, что и в PayOrder (сначала заказ, потом платёж).
 * Если заказ за это время отменили (order_not_payable) или доплатили другими платежами так, что
 * этот платёж больше остатка (amount_exceeds_outstanding), деньги не списываются, а платёж отклоняется.
 */
export class CapturePayPalPayment {
  constructor(
    private readonly orders: OrderGateway,
    private readonly payments: PaymentRepository,
    private readonly payPal: PayPalGateway,
    private readonly events: EventPublisher,
    private readonly tx: TransactionManager,
    private readonly clock: Clock,
  ) {}

  async execute(principal: Principal, paymentId: string): Promise<PaymentDto> {
    const found = await this.payments.findById(paymentId);
    if (!found || !found.isPaidBy(principal.userId)) throw new PaymentNotFoundError(paymentId);
    if (found.method !== 'paypal') throw new PaymentNotCapturableError(paymentId);

    return this.tx.runInTransaction(async () => {
      const order = await this.orders.lockForPayment(found.orderId);
      const payment = await this.payments.lockById(paymentId);
      if (!payment) throw new PaymentNotFoundError(paymentId);

      // Повторное подтверждение того же платежа идемпотентно.
      if (payment.isSucceeded()) return toPaymentDto(payment);
      if (!payment.isPending()) throw new PaymentNotPendingError(payment.id, payment.status);

      const instrument = payment.instrument;
      if (instrument.method !== 'paypal') throw new PaymentNotCapturableError(paymentId);

      // Заказ могли отменить, доплатить другим платежом или сменить ему валюту — тогда списывать нельзя:
      // платёж больше текущего остатка привёл бы к переплате.
      const verdict = payableNow(order, payment.amount);
      if (verdict !== 'ok') {
        payment.decline(verdict, this.clock.now());
        await this.payments.update(payment);
        return toPaymentDto(payment);
      }

      const result = await this.payPal.capture(instrument.checkoutId, payment.id);
      const now = this.clock.now();
      switch (result.status) {
        case 'not_approved':
          throw new PayPalNotApprovedError(payment.id);
        case 'declined':
          payment.decline(result.reason, now);
          await this.payments.update(payment);
          return toPaymentDto(payment);
        case 'completed':
          // PayPal обязан списать ровно сумму checkout в его валюте; иначе это сбой интеграции.
          if (!Money.of(result.amountMinor, result.currency).equals(payment.amount)) {
            throw new Error(
              `PayPal captured ${result.amountMinor} ${result.currency} for payment ${payment.id}, expected ${payment.amount.amountMinor} ${payment.currency}`,
            );
          }
          payment.complete(result.captureId, now, result.payerEmail);
          await this.payments.update(payment);
          await publishPaymentSucceeded(this.events, payment, now);
          return toPaymentDto(payment);
      }
    });
  }
}
