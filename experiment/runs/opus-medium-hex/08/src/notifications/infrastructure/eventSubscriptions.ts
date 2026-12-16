import { EventSubscriber } from '../../shared/application/events';
import { ORDER_CANCELLED, OrderCancelledEvent } from '../../orders/contracts';
import { PAYMENT_REFUNDED, PaymentRefundedEvent } from '../../payments/contracts';
import { NotifyOrderCancelled, NotifyRefundIssued } from '../application/useCases';

/** Входящий адаптер: уведомления реагируют на события других контекстов. */
export function subscribeNotifications(
  bus: EventSubscriber,
  handlers: { orderCancelled: NotifyOrderCancelled; refundIssued: NotifyRefundIssued },
): void {
  bus.subscribe<OrderCancelledEvent>(ORDER_CANCELLED, (event) =>
    handlers.orderCancelled.execute({
      customerId: event.payload.customerId,
      orderId: event.payload.orderId,
      reason: event.payload.reason,
      refundExpected: event.payload.refunds.length > 0,
    }),
  );
  bus.subscribe<PaymentRefundedEvent>(PAYMENT_REFUNDED, (event) =>
    handlers.refundIssued.execute({
      customerId: event.payload.customerId,
      orderId: event.payload.orderId,
      amount: event.payload.amount,
      method: event.payload.method,
      reason: event.payload.reason,
    }),
  );
}
