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
      refundExpected: event.payload.refund !== null,
    }),
  );
  bus.subscribe<PaymentRefundedEvent>(PAYMENT_REFUNDED, (event) =>
    handlers.refundIssued.execute({
      customerId: event.payload.customerId,
      orderId: event.payload.orderId,
      amountKopecks: event.payload.amountKopecks,
      method: event.payload.method,
    }),
  );
}
