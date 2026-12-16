import { Currency } from '../../../shared/domain/currency';
import { Clock, EventPublisher, IdGenerator } from '../../../shared/domain/ports';
import { PaymentMethod } from '../../domain/Payment';
import { Refund } from '../../domain/Refund';
import { PAYMENT_REFUNDED, PaymentRefunded } from '../events';
import { PaymentMethodProcessor, PaymentRepository } from '../ports/ports';

/**
 * Возврат всех успешных платежей по заказу, каждого - через своего провайдера и в своей валюте.
 * Идемпотентен: платёж, по которому возврат уже прошёл, пропускается; неудавшиеся можно повторить.
 */
export class RefundOrderPayment {
  private readonly processors: Map<PaymentMethod, PaymentMethodProcessor>;

  constructor(
    private payments: PaymentRepository, processors: PaymentMethodProcessor[],
    private events: EventPublisher, private ids: IdGenerator, private clock: Clock,
  ) {
    this.processors = new Map(processors.map(p => [p.method, p]));
  }

  async execute(orderId: string, reason: string): Promise<void> {
    let refunded = 0;
    let currency: Currency | null = null;

    for (const payment of await this.payments.findSucceededByOrder(orderId)) {
      if (!payment.transactionId) continue;
      if (await this.payments.hasSucceededRefund(payment.id)) continue;
      const processor = this.processors.get(payment.method);
      if (!processor) throw new Error(`Нет процессора для способа ${payment.method}`);

      const now = this.clock.now();
      const result = await processor.refund({
        transactionId: payment.transactionId, amountKopecks: payment.amountKopecks, currency: payment.currency,
      });
      await this.payments.insertRefund(Refund.create({
        id: this.ids.next(), paymentId: payment.id, orderId, amountKopecks: payment.amountKopecks,
        currency: payment.currency, method: payment.method, status: result.success ? 'succeeded' : 'failed',
        transactionId: result.success ? result.transactionId : null,
        failureReason: result.success ? null : result.reason, cancellationReason: reason, createdAt: now,
      }));
      // Неудачный возврат сохраняется со статусом failed для ручной/повторной обработки.
      if (!result.success) {
        console.error(`Refund failed for payment ${payment.id} (order ${orderId}): ${result.reason}`);
        continue;
      }
      refunded += payment.amountKopecks;
      currency = payment.currency;
    }

    if (refunded > 0 && currency) {
      const event: PaymentRefunded = {
        type: PAYMENT_REFUNDED, occurredAt: this.clock.now(), orderId, amountKopecks: refunded, currency, reason,
      };
      await this.events.publish(event); // одно уведомление на суммарный возврат
    }
  }
}
