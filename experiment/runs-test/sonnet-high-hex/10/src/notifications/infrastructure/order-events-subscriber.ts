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
      refunds: event.refunds.map((refund) => ({
        amountKopecks: refund.amountKopecks,
        currency: refund.currency,
        method: refund.method,
      })),
    }),
  );
}
