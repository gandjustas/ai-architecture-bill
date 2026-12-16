import { NotFoundError } from '../../shared/kernel/errors';
import { Clock, EventBus, TransactionManager } from '../../shared/kernel/ports';
import {
  ITEMS_REFUND_FAILED,
  ITEMS_REFUND_SUCCEEDED,
  ItemsRefundFailed,
  ItemsRefundSucceeded,
  PAYMENT_FAILED,
  PAYMENT_SUCCEEDED,
  PaymentFailed,
  PaymentSucceeded,
  REFUND_FAILED,
  REFUND_SUCCEEDED,
  RefundFailed,
  RefundSucceeded,
} from '../../payments/public-events';
import { ORDER_CANCELLED, OrderCancelled } from '../public-events';
import { CatalogGateway, OrderRepository } from './ports';

/** Реакция контекста orders на события контекста payments (оплата и возврат). */
export class PaymentEventHandlers {
  constructor(
    private readonly orders: OrderRepository,
    private readonly catalog: CatalogGateway,
    private readonly tx: TransactionManager,
    private readonly events: EventBus,
    private readonly clock: Clock,
  ) {}

  register(bus: EventBus): void {
    bus.subscribe<PaymentSucceeded>(PAYMENT_SUCCEEDED, (event) => this.onPaymentSucceeded(event));
    bus.subscribe<PaymentFailed>(PAYMENT_FAILED, (event) => this.onPaymentFailed(event));
    bus.subscribe<RefundSucceeded>(REFUND_SUCCEEDED, (event) => this.onRefundSucceeded(event));
    bus.subscribe<RefundFailed>(REFUND_FAILED, (event) => this.onRefundFailed(event));
    bus.subscribe<ItemsRefundSucceeded>(ITEMS_REFUND_SUCCEEDED, (event) => this.onItemsRefundSucceeded(event));
    bus.subscribe<ItemsRefundFailed>(ITEMS_REFUND_FAILED, (event) => this.onItemsRefundFailed(event));
  }

  /** Деньги за позиции возвращены: позиции считаются возвращёнными и возвращаются на склад, заказ остаётся как был. */
  private onItemsRefundSucceeded(event: ItemsRefundSucceeded): Promise<void> {
    return this.tx.run(async () => {
      const order = await this.load(event.orderId);
      const refund = order.completeItemRefund(event.itemRefundId, event.amountKopecks, this.clock.now());
      await this.orders.save(order);
      await this.catalog.release([...refund.items]);
    });
  }

  /** Деньги за позиции вернуть не удалось: позиции остаются за покупателем, уже возвращённая часть денег запоминается. */
  private onItemsRefundFailed(event: ItemsRefundFailed): Promise<void> {
    return this.tx.run(async () => {
      const order = await this.load(event.orderId);
      order.failItemRefund(event.itemRefundId, event.reason, event.refundedKopecks, this.clock.now());
      await this.orders.save(order);
    });
  }

  private onPaymentSucceeded(event: PaymentSucceeded): Promise<void> {
    return this.tx.run(async () => {
      const order = await this.load(event.orderId);
      order.completePayment(event.amountKopecks, this.clock.now());
      await this.orders.save(order);
    });
  }

  private onPaymentFailed(event: PaymentFailed): Promise<void> {
    return this.tx.run(async () => {
      const order = await this.load(event.orderId);
      order.failPayment(event.amountKopecks);
      await this.orders.save(order);
    });
  }

  /** Деньги возвращены: заказ отменяется, остатки возвращаются на склад, дальше - уведомление. */
  private async onRefundSucceeded(event: RefundSucceeded): Promise<void> {
    const { customerId, currency, reason, refundedKopecks } = await this.tx.run(async () => {
      const order = await this.load(event.orderId);
      order.completeRefundCancellation(this.clock.now(), event.amountKopecks);
      await this.orders.save(order);
      // На склад - только позиции, которые остались у покупателя: возвращённые ранее уже вернулись при их возврате
      await this.catalog.release(order.unreturnedItems());
      return {
        customerId: order.customerId,
        currency: order.currency,
        reason: order.cancellationReason as string,
        refundedKopecks: order.refundedKopecks,
      };
    });

    const cancelled: OrderCancelled = {
      type: ORDER_CANCELLED,
      occurredAt: this.clock.now(),
      orderId: event.orderId,
      customerId,
      currency,
      // Всего возвращено покупателю по заказу (с прежними возвратами за позиции и неудавшимися попытками отмены)
      refundedKopecks,
      reason,
    };
    await this.events.publish(cancelled);
  }

  /**
   * Возврат удался не по всем платежам: заказ не отменяется. Что уже вернули, вычитается из оплаченной суммы
   * (заказ остаётся оплаченным или оплаченным частично), повторная отмена вернёт остальное.
   */
  private onRefundFailed(event: RefundFailed): Promise<void> {
    return this.tx.run(async () => {
      const order = await this.load(event.orderId);
      order.rejectRefund(event.refundedKopecks);
      await this.orders.save(order);
    });
  }

  private async load(orderId: string) {
    const order = await this.orders.findById(orderId, { forUpdate: true });
    if (!order) throw new NotFoundError('Order not found');
    return order;
  }
}
