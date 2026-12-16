import { Clock, EventPublisher, IdGenerator } from '../../../shared/domain/ports';
import { PaymentMethod } from '../../domain/Payment';
import { Refund } from '../../domain/Refund';
import { PAYMENT_REFUNDED, PaymentRefunded } from '../events';
import { PaymentMethodProcessor, PaymentRepository } from '../ports/ports';

/** Возврат денег за отменённый оплаченный заказ через провайдера исходного платежа. Идемпотентен. */
export class RefundOrderPayment {
  private readonly processors: Map<PaymentMethod, PaymentMethodProcessor>;

  constructor(
    private payments: PaymentRepository, processors: PaymentMethodProcessor[],
    private events: EventPublisher, private ids: IdGenerator, private clock: Clock,
  ) {
    this.processors = new Map(processors.map(p => [p.method, p]));
  }

  async execute(orderId: string, reason: string): Promise<void> {
    const payment = await this.payments.findSucceededByOrder(orderId);
    if (!payment || !payment.transactionId) return;
    if (await this.payments.hasSucceededRefund(orderId)) return;
    const processor = this.processors.get(payment.method);
    if (!processor) throw new Error(`Нет процессора для способа ${payment.method}`);

    const now = this.clock.now();
    const result = await processor.refund({
      transactionId: payment.transactionId, amountKopecks: payment.amountKopecks, currency: payment.currency,
    });
    await this.payments.insertRefund(Refund.create({
      id: this.ids.next(), paymentId: payment.id, orderId, amountKopecks: payment.amountKopecks, currency: payment.currency,
      method: payment.method, status: result.success ? 'succeeded' : 'failed',
      transactionId: result.success ? result.transactionId : null,
      failureReason: result.success ? null : result.reason, cancellationReason: reason, createdAt: now,
    }));
    // Неудачный возврат сохраняется со статусом failed для ручной/повторной обработки.
    if (!result.success) { console.error(`Refund failed for order ${orderId}: ${result.reason}`); return; }

    const event: PaymentRefunded = {
      type: PAYMENT_REFUNDED, occurredAt: now, orderId, amountKopecks: payment.amountKopecks, currency: payment.currency, reason,
    };
    await this.events.publish(event);
  }
}
