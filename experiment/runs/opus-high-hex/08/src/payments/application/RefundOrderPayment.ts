import type { Clock, EventPublisher, TransactionManager } from '../../shared/application/ports';
import type { Currency } from '../../shared/domain/Currency';
import { PAYMENT_REFUNDED, type PaymentRefunded } from '../contracts/events';
import { RefundFailedError } from '../domain/errors';
import type { Payment } from '../domain/Payment';
import type { PaymentRepository } from '../domain/PaymentRepository';
import type { CardPaymentGateway, PayPalGateway, RefundResult } from './ports';

/**
 * Возврат денег за отменённый заказ: возвращаются **все** успешные платежи по заказу (заказ мог быть
 * оплачен частями и разными способами). Каждый платёж возвращается через того же провайдера,
 * которым был принят (карточный шлюз или PayPal), в своей сумме и в валюте заказа. Причина отмены
 * передаётся провайдеру, сохраняется в платеже и публикуется в PaymentRefunded (по событию на платёж).
 *
 * Вызывается в транзакции отмены заказа (по событию OrderCancelled). Сумма всех успешных и уже
 * возвращённых платежей должна совпасть с refundMinor из события — иначе это рассогласование
 * контекстов, и отмена откатывается. Если провайдер отказал хотя бы в одном возврате, бросается
 * RefundFailedError и отмена откатывается целиком: заказ остаётся неотменённым. Возвраты, которые
 * провайдеры к этому моменту уже выполнили, при повторной отмене не задвоятся: ключ идемпотентности
 * возврата привязан к платежу. Повторный вызов, когда всё уже возвращено, ничего не делает.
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
      const all = await this.payments.findByOrderId(input.orderId);
      const received = all.filter((p) => p.isSucceeded() || p.status === 'refunded');
      const receivedMinor = received.reduce((sum, p) => sum + p.amount.amountMinor, 0);
      if (receivedMinor !== input.amountMinor || received.some((p) => p.currency !== input.currency)) {
        throw new Error(
          `Refund of ${input.amountMinor} ${input.currency} for order ${input.orderId} does not match its payments (${receivedMinor})`,
        );
      }

      for (const found of received.filter((p) => p.isSucceeded())) {
        const payment = (await this.payments.lockById(found.id))!;
        if (!payment.isSucceeded()) continue; // уже возвращён параллельно
        await this.refund(payment, input.orderId, input.reason);
      }
    });
  }

  private async refund(payment: Payment, orderId: string, reason: string): Promise<void> {
    const result = await this.refundWithProvider(payment, reason);
    if (result.status === 'failed') {
      throw new RefundFailedError(orderId, `payment ${payment.id}: ${result.reason}`);
    }

    const now = this.clock.now();
    payment.markRefunded(result.refundId, reason, now);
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
      reason,
    };
    await this.events.publish(event);
  }

  /** Выбор провайдера по способу, которым был принят платёж; сумма и валюта — как у платежа. */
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
