import { Clock, EventBus, IdGenerator } from '../../shared/kernel/ports';
import { ORDER_REFUND_REQUESTED, OrderRefundRequested } from '../../orders/public-events';
import { Payment } from '../domain/Payment';
import { Refund } from '../domain/Refund';
import { PaymentMethod } from '../domain/PaymentInstrument';
import {
  REFUND_FAILED,
  REFUND_SUCCEEDED,
  RefundFailed,
  RefundSucceeded,
} from '../public-events';
import { PaymentProcessor, PaymentRepository, RefundRepository, RefundResult } from './ports';

/**
 * Возврат денег за отменённый оплаченный заказ.
 * Заказ мог быть оплачен несколькими платежами (в том числе разными способами), поэтому возвращаются ВСЕ его
 * успешные платежи: для каждого выбирается процессор того способа, которым платили (карта / PayPal), и делается
 * отдельный возврат на сумму этого платежа.
 * Итог всегда сообщается одним событием, чтобы заказ не завис в состоянии «возврат в процессе»:
 *  - payments.refund-succeeded - вернули всё (заказ можно отменять);
 *  - payments.refund-failed - хотя бы один возврат не прошёл. В событии указано, сколько всё же успели вернуть;
 *    остальные платежи остаются успешными, и повторная отмена вернёт их (уже возвращённые не затрагиваются).
 * Сбой одного возврата не останавливает остальные: деньги возвращаются там, где это возможно.
 */
export class RefundOrderPayment {
  private readonly processors: Map<PaymentMethod, PaymentProcessor>;

  constructor(
    private readonly payments: PaymentRepository,
    private readonly refunds: RefundRepository,
    processors: PaymentProcessor[],
    private readonly events: EventBus,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {
    this.processors = new Map(processors.map((p) => [p.method, p] as const));
  }

  register(bus: EventBus): void {
    bus.subscribe<OrderRefundRequested>(ORDER_REFUND_REQUESTED, (event) => this.execute(event.orderId, event.reason));
  }

  async execute(orderId: string, reason: string): Promise<void> {
    let outcome: RefundSucceeded | RefundFailed;
    try {
      outcome = await this.refundAll(orderId, reason);
    } catch (error) {
      outcome = this.failed(orderId, error instanceof Error ? error.message : 'Refund failed', 0);
    }
    // Публикация вне try: ошибка обработчика результата не должна превращать успешный возврат в «неуспешный»
    await this.events.publish(outcome);
  }

  private async refundAll(orderId: string, reason: string): Promise<RefundSucceeded | RefundFailed> {
    const payments = await this.payments.findSucceededByOrderId(orderId);
    if (payments.length === 0) return this.failed(orderId, 'No successful payment found for the order', 0);

    let refundedKopecks = 0;
    let refundedCount = 0;
    const failures: string[] = [];
    let currency = payments[0]!.currency;

    for (const payment of payments) {
      currency = payment.currency;
      let error: string | null;
      try {
        error = await this.refundOne(payment, reason);
      } catch (e) {
        error = e instanceof Error ? e.message : 'Refund failed';
      }
      if (error === null) {
        refundedKopecks += payment.amountKopecks;
        refundedCount += 1;
      } else {
        failures.push(`payment ${payment.id} (${payment.method}): ${error}`);
      }
    }

    if (failures.length > 0) {
      return this.failed(orderId, `Not all payments could be refunded - ${failures.join('; ')}`, refundedKopecks);
    }
    // Если до этого уже была неудачная попытка отмены, часть платежей вернули раньше: в уведомление идёт общая сумма
    const alreadyRefunded = (await this.payments.list({ orderId }))
      .filter((p) => p.status === 'REFUNDED')
      .reduce((sum, p) => sum + p.amountKopecks, 0);
    return {
      type: REFUND_SUCCEEDED,
      occurredAt: this.clock.now(),
      orderId,
      amountKopecks: Math.max(alreadyRefunded, refundedKopecks),
      paymentsRefunded: refundedCount,
      currency,
    };
  }

  /** Возврат одного платежа его же провайдером. Возвращает null при успехе или текст причины отказа. */
  private async refundOne(payment: Payment, reason: string): Promise<string | null> {
    const processor = this.processors.get(payment.method);
    if (!processor || !payment.transactionId) {
      return `Refunds are not available for payment method "${payment.method}"`;
    }

    const refund = Refund.initiate({
      id: this.ids.next(),
      paymentId: payment.id,
      orderId: payment.orderId,
      customerId: payment.customerId,
      amountKopecks: payment.amountKopecks,
      currency: payment.currency,
      method: payment.method,
      reason,
      createdAt: this.clock.now(),
    });
    await this.refunds.save(refund);

    let result: RefundResult;
    try {
      result = await processor.refund({
        refundId: refund.id,
        paymentId: payment.id,
        transactionId: payment.transactionId,
        amountKopecks: payment.amountKopecks,
        currency: payment.currency,
        reason: refund.reason,
      });
    } catch {
      result = { succeeded: false, reason: 'Payment provider is unavailable' };
    }

    const now = this.clock.now();
    if (!result.succeeded) {
      refund.fail(result.reason, now);
      await this.refunds.save(refund);
      return result.reason;
    }

    refund.succeed(result.providerRefundId, now);
    await this.refunds.save(refund);
    payment.markRefunded();
    await this.payments.save(payment);
    return null;
  }

  private failed(orderId: string, reason: string, refundedKopecks: number): RefundFailed {
    return { type: REFUND_FAILED, occurredAt: this.clock.now(), orderId, reason, refundedKopecks };
  }
}
