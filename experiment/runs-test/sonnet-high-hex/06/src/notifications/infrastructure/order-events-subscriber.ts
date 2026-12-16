import { ORDER_CANCELLED, OrderCancelledEvent } from '../../orders';
import { EventSubscriber } from '../../shared/kernel/events';
import { NotifyOrderCancelled } from '../application/notify-order-cancelled';

/** Driving adapter: translates the orders context's events into notification use cases. */
export function subscribeToOrderEvents(
  events: EventSubscriber,
  useCases: { orderCancelled: NotifyOrderCancelled },
): void {
  events.subscribe<OrderCancelledEvent>(ORDER_CANCELLED, (event) =>
    useCases.orderCancelled.execute({
      userId: event.userId,
      orderId: event.orderId,
      reason: event.reason,
      refund: event.refund
        ? {
            amountKopecks: event.refund.amountKopecks,
            currency: event.refund.currency,
            method: event.refund.method,
          }
        : null,
    }),
  );
}
