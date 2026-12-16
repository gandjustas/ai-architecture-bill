import { Clock, EventBus, IdGenerator } from '../../shared/kernel/ports';
import { ORDER_REFUND_REQUESTED, OrderRefundRequested } from '../../orders/public-events';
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
 * Находит успешный платёж, выбирает процессор того способа оплаты, которым платили (карта / PayPal),
 * делает возврат и публикует payments.refund-succeeded или payments.refund-failed.
 * Результат всегда сообщается событием, чтобы заказ не завис в состоянии «возврат в процессе».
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
      outcome = await this.refund(orderId, reason);
    } catch (error) {
      outcome = this.failed(orderId, error instanceof Error ? error.message : 'Refund failed');
    }
    // Публикация вне try: ошибка обработчика результата не должна превращать успешный возврат в «неуспешный»
    await this.events.publish(outcome);
  }

  private async refund(orderId: string, reason: string): Promise<RefundSucceeded | RefundFailed> {
    const payment = await this.payments.findSucceededByOrderId(orderId);
    if (!payment) return this.failed(orderId, 'No successful payment found for the order');

    const processor = this.processors.get(payment.method);
    if (!processor || !payment.transactionId) {
      return this.failed(orderId, `Refunds are not available for payment method "${payment.method}"`);
    }

    const refund = Refund.initiate({
      id: this.ids.next(),
      paymentId: payment.id,
      orderId,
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
      return this.failed(orderId, result.reason);
    }

    refund.succeed(result.providerRefundId, now);
    await this.refunds.save(refund);
    payment.markRefunded();
    await this.payments.save(payment);

    return {
      type: REFUND_SUCCEEDED,
      occurredAt: now,
      refundId: refund.id,
      orderId,
      amountKopecks: refund.amountKopecks,
      currency: refund.currency,
    };
  }

  private failed(orderId: string, reason: string): RefundFailed {
    return { type: REFUND_FAILED, occurredAt: this.clock.now(), orderId, reason };
  }
}
