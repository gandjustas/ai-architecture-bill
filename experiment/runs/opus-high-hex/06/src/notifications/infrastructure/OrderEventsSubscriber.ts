import { ORDER_CANCELLED, type OrderCancelled } from '../../orders/contracts/events';
import type { EventSubscriber } from '../../shared/application/ports';
import type { NotifyOrderCancelled } from '../application/NotifyOrderCancelled';

/** Входящий адаптер: событие orders -> уведомление покупателя. */
export function subscribeToOrderEvents(subscriber: EventSubscriber, notifyOrderCancelled: NotifyOrderCancelled): void {
  subscriber.subscribe<OrderCancelled>(ORDER_CANCELLED, (event) =>
    notifyOrderCancelled.execute({
      orderId: event.orderId,
      customerId: event.customerId,
      refundMinor: event.refundMinor,
      currency: event.currency,
      cancelledBy: event.cancelledBy,
      reason: event.reason,
    }),
  );
}
