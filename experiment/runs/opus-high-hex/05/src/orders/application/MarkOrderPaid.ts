import type { Clock, EventPublisher, TransactionManager } from '../../shared/application/ports';
import type { Currency } from '../../shared/domain/Currency';
import { Money } from '../../shared/domain/Money';
import { ORDER_PAID, type OrderPaid } from '../contracts/events';
import { OrderNotFoundError } from '../domain/errors';
import type { OrderRepository } from '../domain/repositories';

/** Реакция на успешный платёж: перевести заказ в статус «оплачен» (сумма и валюта должны совпасть с заказом). */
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
      order.markPaid(Money.of(input.amountMinor, input.currency), now);
      await this.orders.update(order);

      const event: OrderPaid = {
        type: ORDER_PAID,
        occurredAt: now,
        orderId: order.id,
        customerId: order.customerId,
        paymentId: input.paymentId,
        totalMinor: order.total.amountMinor,
        currency: order.currency,
      };
      await this.events.publish(event);
    });
  }
}
