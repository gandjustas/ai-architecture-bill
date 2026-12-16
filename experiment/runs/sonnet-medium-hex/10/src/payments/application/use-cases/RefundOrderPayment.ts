import { Currency } from '../../../shared/domain/currency';
import { ConflictError, ValidationError } from '../../../shared/domain/errors';
import { Clock, EventPublisher, IdGenerator, TransactionManager } from '../../../shared/domain/ports';
import { PaymentMethod } from '../../domain/Payment';
import { Refund } from '../../domain/Refund';
import { PAYMENT_REFUNDED, PaymentRefunded } from '../events';
import { PaymentMethodProcessor, PaymentRepository } from '../ports/ports';

/**
 * Возврат денег по заказу: всей оставшейся суммы (отмена) или заданной суммы (возврат части позиций).
 * Сумма распределяется по успешным платежам заказа - от последнего к первому, - каждый возврат идёт
 * через провайдера своего платежа и в его валюте. Суммарно возвращённое по платежу не превышает
 * оплаченного. Платежи/возвраты по заказу сериализуются блокировкой.
 */
export class RefundOrderPayment {
  private readonly processors: Map<PaymentMethod, PaymentMethodProcessor>;

  constructor(
    private payments: PaymentRepository, processors: PaymentMethodProcessor[],
    private events: EventPublisher, private ids: IdGenerator, private clock: Clock,
    private tx: TransactionManager,
  ) {
    this.processors = new Map(processors.map(p => [p.method, p]));
  }

  /** @param amountKopecks сколько вернуть; без значения - всё, что ещё не возвращено. */
  async execute(orderId: string, reason: string, amountKopecks?: number): Promise<void> {
    const { refunded, currency } = await this.tx.run(async () => {
      await this.payments.lockOrder(orderId);
      const succeeded = await this.payments.findSucceededByOrder(orderId); // по возрастанию времени
      const refundedBy = await this.payments.sumSucceededRefundsByPayment(orderId);
      const available = succeeded.map(payment => ({
        payment, available: payment.amountKopecks - (refundedBy.get(payment.id) ?? 0),
      }));
      const totalAvailable = available.reduce((s, a) => s + a.available, 0);

      const target = amountKopecks ?? totalAvailable;
      if (!Number.isSafeInteger(target) || target < 0) throw new ValidationError('Некорректная сумма возврата');
      if (target > totalAvailable) throw new ConflictError('Сумма возврата превышает оплаченное по заказу');

      let left = target;
      let refundedTotal = 0;
      let cur: Currency | null = null;
      for (const { payment, available: avail } of [...available].reverse()) {
        if (left <= 0) break;
        if (avail <= 0 || !payment.transactionId) continue;
        const processor = this.processors.get(payment.method);
        if (!processor) throw new Error(`Нет процессора для способа ${payment.method}`);

        const take = Math.min(left, avail);
        left -= take;
        const now = this.clock.now();
        const result = await processor.refund({
          transactionId: payment.transactionId, amountKopecks: take, currency: payment.currency,
        });
        await this.payments.insertRefund(Refund.create({
          id: this.ids.next(), paymentId: payment.id, orderId, amountKopecks: take,
          currency: payment.currency, method: payment.method, status: result.success ? 'succeeded' : 'failed',
          transactionId: result.success ? result.transactionId : null,
          failureReason: result.success ? null : result.reason, cancellationReason: reason, createdAt: now,
        }));
        // Неудачный возврат сохраняется со статусом failed для ручной/повторной обработки.
        if (!result.success) {
          console.error(`Refund failed for payment ${payment.id} (order ${orderId}): ${result.reason}`);
          continue;
        }
        refundedTotal += take;
        cur = payment.currency;
      }
      return { refunded: refundedTotal, currency: cur };
    });

    if (refunded > 0 && currency) {
      const event: PaymentRefunded = {
        type: PAYMENT_REFUNDED, occurredAt: this.clock.now(), orderId, amountKopecks: refunded, currency, reason,
      };
      await this.events.publish(event); // одно уведомление на суммарный возврат
    }
  }
}
