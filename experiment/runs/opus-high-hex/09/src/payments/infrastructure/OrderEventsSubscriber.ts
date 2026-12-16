import { ORDER_CANCELLED, type OrderCancelled } from '../../orders/contracts/events';
import type { EventSubscriber } from '../../shared/application/ports';
import type { RefundOrderPayment } from '../application/RefundOrderPayment';

/** Входящий адаптер: отмена оплаченного заказа (событие orders) -> возврат денег (use case payments). */
export function subscribeToOrderEvents(subscriber: EventSubscriber, refundOrderPayment: RefundOrderPayment): void {
  subscriber.subscribe<OrderCancelled>(ORDER_CANCELLED, async (event) => {
    if (event.refundMinor === null) return;
    await refundOrderPayment.execute({
      orderId: event.orderId,
      amountMinor: event.refundMinor,
      currency: event.currency,
      reason: event.reason,
    });
  });
}
