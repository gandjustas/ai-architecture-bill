import type { Clock, EventPublisher, TransactionManager } from '../../shared/application/ports';
import type { Currency } from '../../shared/domain/Currency';
import { Money } from '../../shared/domain/Money';
import { PAYMENT_REFUNDED, type PaymentRefunded } from '../contracts/events';
import { RefundFailedError } from '../domain/errors';
import type { Payment } from '../domain/Payment';
import type { PaymentRepository } from '../domain/PaymentRepository';
import type { CardPaymentGateway, PayPalGateway, RefundResult } from './ports';

/**
 * Возврат денег за отменённый оплаченный заказ — через того же провайдера,
 * которым платил покупатель (карточный шлюз или PayPal), и в валюте заказа
 * (она же валюта платежа). Причина отмены заказа передаётся провайдеру, сохраняется в платеже
 * и публикуется в PaymentRefunded.
 *
 * Вызывается в транзакции отмены заказа (по событию OrderCancelled). Если провайдер
 * отказал, бросается RefundFailedError и отмена откатывается: заказ остаётся оплаченным,
 * остатки не возвращаются. Повторный вызов для уже возвращённого платежа ничего не делает.
 */
export class RefundOrderPayment {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly cardGateway: CardPaymentGateway,
    private readonly payPalGateway: PayPalGateway,
    private readonly events: EventPublisher,
    private readonly tx: TransactionManager,
    private readonly clock: Clock,
  ) {}

  async execute(input: { orderId: string; amountMinor: number; currency: Currency; reason: string }): Promise<void> {
    await this.tx.runInTransaction(async () => {
      const payments = await this.payments.findByOrderId(input.orderId);
      if (payments.some((p) => p.status === 'refunded')) return;

      const found = payments.find((p) => p.isSucceeded());
      if (!found) {
        throw new Error(`Order ${input.orderId} is marked as paid but has no successful payment`);
      }
      const payment = (await this.payments.lockById(found.id))!;
      if (!payment.amount.equals(Money.of(input.amountMinor, input.currency))) {
        throw new Error(`Refund amount or currency for order ${input.orderId} does not match the payment`);
      }

      const result = await this.refundWithProvider(payment, input.reason);
      if (result.status === 'failed') {
        throw new RefundFailedError(input.orderId, result.reason);
      }

      const now = this.clock.now();
      payment.markRefunded(result.refundId, input.reason, now);
      await this.payments.update(payment);

      const event: PaymentRefunded = {
        type: PAYMENT_REFUNDED,
        occurredAt: now,
        paymentId: payment.id,
        orderId: payment.orderId,
        customerId: payment.customerId,
        amountMinor: payment.amount.amountMinor,
        currency: payment.currency,
        method: payment.method,
        refundId: result.refundId,
        reason: input.reason,
      };
      await this.events.publish(event);
    });
  }

  /** Выбор провайдера по способу, которым был оплачен заказ; сумма и валюта — как у платежа. */
  private refundWithProvider(payment: Payment, reason: string): Promise<RefundResult> {
    const transactionId = payment.providerTransactionId;
    if (!transactionId) throw new Error(`Payment ${payment.id} has no provider transaction`);
    const idempotencyKey = `refund-${payment.id}`;

    switch (payment.instrument.method) {
      case 'card':
        return this.cardGateway.refund({
          idempotencyKey,
          transactionId,
          amountMinor: payment.amount.amountMinor,
          currency: payment.currency,
          reason,
        });
      case 'paypal':
        return this.payPalGateway.refund({
          idempotencyKey,
          captureId: transactionId,
          amountMinor: payment.amount.amountMinor,
          currency: payment.currency,
          reason,
        });
    }
  }
}
