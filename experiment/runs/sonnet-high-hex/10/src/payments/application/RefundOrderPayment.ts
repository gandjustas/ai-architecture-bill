import { Clock, EventBus, IdGenerator } from '../../shared/kernel/ports';
import { Currency } from '../../shared/kernel/money';
import {
  ORDER_ITEMS_REFUND_REQUESTED,
  ORDER_REFUND_REQUESTED,
  OrderItemsRefundRequested,
  OrderRefundRequested,
} from '../../orders/public-events';
import { Payment } from '../domain/Payment';
import { Refund } from '../domain/Refund';
import { PaymentMethod } from '../domain/PaymentInstrument';
import {
  ITEMS_REFUND_FAILED,
  ITEMS_REFUND_SUCCEEDED,
  ItemsRefundFailed,
  ItemsRefundSucceeded,
  REFUND_FAILED,
  REFUND_SUCCEEDED,
  RefundFailed,
  RefundSucceeded,
} from '../public-events';
import { PaymentProcessor, PaymentRepository, RefundRepository, RefundResult } from './ports';

/** Ход одного возврата: сколько денег уже возвращено и что пошло не так. Заполняется по ходу, поэтому виден и при сбое. */
interface RefundRun {
  currency: Currency | null;
  refundedKopecks: number;
  paymentsRefunded: number;
  failures: string[];
}

/**
 * Возврат денег по заказу: при отмене оплаченного заказа и за часть его позиций.
 *
 * Заказ мог быть оплачен несколькими платежами (в том числе разными способами), поэтому сумма возврата
 * РАСПРЕДЕЛЯЕТСЯ по успешным платежам: начиная с самых новых, из каждого платежа берётся не больше, чем по нему
 * ещё можно вернуть (сумма платежа минус уже возвращённое), пока не наберётся нужная сумма. По каждому платежу делается
 * отдельный возврат (запись refunds) тем же провайдером, которым платили (карта / PayPal), на свою долю суммы.
 * Если возврат по платежу не прошёл, остаток суммы пробуем взять из других платежей. Платёж, возвращённый целиком,
 * получает статус REFUNDED, частично возвращённый остаётся SUCCEEDED с refundedKopecks.
 *
 * Итог всегда сообщается одним событием, чтобы заказ не завис в промежуточном состоянии:
 *  - отмена: payments.refund-succeeded / payments.refund-failed;
 *  - возврат за позиции: payments.items-refund-succeeded / payments.items-refund-failed.
 * В событии об ошибке указано, сколько денег всё же успели вернуть.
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
    bus.subscribe<OrderRefundRequested>(ORDER_REFUND_REQUESTED, (event) =>
      this.refundCancelledOrder(event.orderId, event.reason, event.amountKopecks),
    );
    bus.subscribe<OrderItemsRefundRequested>(ORDER_ITEMS_REFUND_REQUESTED, (event) => this.refundItems(event));
  }

  /** Отмена оплаченного заказа: возвращаются все деньги, которые сейчас у нас по заказу. */
  async refundCancelledOrder(orderId: string, reason: string, amountKopecks: number): Promise<void> {
    const run = await this.run(orderId, reason, amountKopecks);
    const now = this.clock.now();
    const outcome: RefundSucceeded | RefundFailed =
      run.failures.length === 0 && run.currency
        ? {
            type: REFUND_SUCCEEDED,
            occurredAt: now,
            orderId,
            amountKopecks: run.refundedKopecks,
            paymentsRefunded: run.paymentsRefunded,
            currency: run.currency,
          }
        : {
            type: REFUND_FAILED,
            occurredAt: now,
            orderId,
            reason: describe(run),
            refundedKopecks: run.refundedKopecks,
          };
    // Публикация вне try: ошибка обработчика результата не должна превращать успешный возврат в «неуспешный»
    await this.events.publish(outcome);
  }

  /** Возврат за часть позиций заказа: возвращается сумма за эти позиции, заказ при этом не отменяется. */
  async refundItems(event: OrderItemsRefundRequested): Promise<void> {
    const run = await this.run(event.orderId, event.reason, event.amountKopecks);
    const now = this.clock.now();
    const outcome: ItemsRefundSucceeded | ItemsRefundFailed =
      run.failures.length === 0
        ? {
            type: ITEMS_REFUND_SUCCEEDED,
            occurredAt: now,
            orderId: event.orderId,
            itemRefundId: event.itemRefundId,
            amountKopecks: run.refundedKopecks,
            currency: run.currency ?? event.currency,
            paymentsRefunded: run.paymentsRefunded,
          }
        : {
            type: ITEMS_REFUND_FAILED,
            occurredAt: now,
            orderId: event.orderId,
            itemRefundId: event.itemRefundId,
            reason: describe(run),
            refundedKopecks: run.refundedKopecks,
          };
    await this.events.publish(outcome);
  }

  /** Распределяет amountKopecks по успешным платежам заказа и возвращает по каждому его долю. Никогда не бросает. */
  private async run(orderId: string, reason: string, amountKopecks: number): Promise<RefundRun> {
    const run: RefundRun = { currency: null, refundedKopecks: 0, paymentsRefunded: 0, failures: [] };
    try {
      // Новые платежи первыми; платежи без остатка (возвращены целиком) репозиторий не отдаёт
      const payments = (await this.payments.findSucceededByOrderId(orderId)).reverse();
      run.currency = payments[0]?.currency ?? null;

      const available = payments.reduce((sum, p) => sum + p.refundableKopecks, 0);
      if (payments.length === 0) {
        run.failures.push('No successful payment found for the order');
      } else if (available < amountKopecks) {
        // Лучше отказать сразу, чем вернуть часть и оставить заказ в неопределённом состоянии
        run.failures.push(`The payments of the order can return only ${available}, ${amountKopecks} requested`);
      } else {
        let remaining = amountKopecks;
        for (const payment of payments) {
          if (remaining <= 0) break;
          const share = Math.min(payment.refundableKopecks, remaining);
          if (share <= 0) continue;
          const error = await this.refundShare(payment, share, reason);
          if (error === null) {
            remaining -= share;
            run.refundedKopecks += share;
            run.paymentsRefunded += 1;
          } else {
            run.failures.push(`payment ${payment.id} (${payment.method}): ${error}`);
          }
        }
        // Доли неудавшихся платежей могли добрать другие платежи: если всё набрано, ошибки по ним не считаются провалом
        if (remaining <= 0) run.failures.length = 0;
      }
    } catch (error) {
      run.failures.push(error instanceof Error ? error.message : 'Refund failed');
    }
    return run;
  }

  /** Возврат доли суммы по одному платежу его же провайдером. Возвращает null при успехе или текст причины отказа. */
  private async refundShare(payment: Payment, shareKopecks: number, reason: string): Promise<string | null> {
    const processor = this.processors.get(payment.method);
    if (!processor || !payment.transactionId) {
      return `Refunds are not available for payment method "${payment.method}"`;
    }

    try {
      const refund = Refund.initiate({
        id: this.ids.next(),
        paymentId: payment.id,
        orderId: payment.orderId,
        customerId: payment.customerId,
        amountKopecks: shareKopecks,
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
          amountKopecks: shareKopecks,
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
      payment.applyRefund(shareKopecks);
      await this.payments.save(payment);
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : 'Refund failed';
    }
  }
}

function describe(run: RefundRun): string {
  return run.failures.length > 0
    ? `Not all of the money could be refunded - ${run.failures.join('; ')}`
    : 'Refund failed';
}
