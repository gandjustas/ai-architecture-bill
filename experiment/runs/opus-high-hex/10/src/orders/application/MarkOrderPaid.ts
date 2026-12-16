import type { Clock, EventPublisher, TransactionManager } from '../../shared/application/ports';
import type { Currency } from '../../shared/domain/Currency';
import { Money } from '../../shared/domain/Money';
import { ORDER_PAID, ORDER_PAYMENT_RECEIVED, type OrderPaid, type OrderPaymentReceived } from '../contracts/events';
import { OrderNotFoundError } from '../domain/errors';
import type { OrderRepository } from '../domain/repositories';

/**
 * Реакция на успешный платёж (событие PaymentSucceeded): засчитать его в оплату заказа.
 * Заказ можно оплачивать частями; когда сумма успешных платежей сравнялась с суммой заказа,
 * он становится оплаченным и публикуется OrderPaid. Переплату и платёж в другой валюте
 * отклоняет агрегат Order. Повторная доставка того же события ничего не меняет.
 */
export class MarkOrderPaid {
  constructor(
    private readonly orders: OrderRepository,
    private readonly events: EventPublisher,
    private readonly tx: TransactionManager,
    private readonly clock: Clock,
  ) {}

  async execute(input: { orderId: string; paymentId: string; amountMinor: number; currency: Currency }): Promise<void> {
    await this.tx.runInTransaction(async () => {
      const order = await this.orders.lockById(input.orderId);
      if (!order) throw new OrderNotFoundError(input.orderId);

      const now = this.clock.now();
      const recorded = order.recordPayment(input.paymentId, Money.of(input.amountMinor, input.currency), now);
      if (!recorded) return;
      await this.orders.update(order);

      const received: OrderPaymentReceived = {
        type: ORDER_PAYMENT_RECEIVED,
        occurredAt: now,
        orderId: order.id,
        customerId: order.customerId,
        paymentId: input.paymentId,
        amountMinor: input.amountMinor,
        paidMinor: order.paidAmount.amountMinor,
        outstandingMinor: order.outstanding.amountMinor,
        currency: order.currency,
      };
      await this.events.publish(received);

      if (order.isFullyPaid) {
        const paid: OrderPaid = {
          type: ORDER_PAID,
          occurredAt: now,
          orderId: order.id,
          customerId: order.customerId,
          paymentIds: order.payments.map((p) => p.paymentId),
          totalMinor: order.total.amountMinor,
          currency: order.currency,
        };
        await this.events.publish(paid);
      }
    });
  }
}
