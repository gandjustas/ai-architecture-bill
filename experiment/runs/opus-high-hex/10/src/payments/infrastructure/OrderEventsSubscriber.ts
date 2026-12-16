import {
  ORDER_CANCELLED,
  ORDER_ITEMS_RETURNED,
  type OrderCancelled,
  type OrderItemsReturned,
} from '../../orders/contracts/events';
import type { EventSubscriber } from '../../shared/application/ports';
import { cancellationOperationId, type RefundOrderPayment } from '../application/RefundOrderPayment';

/**
 * Входящий адаптер: события orders -> возврат денег (use case payments).
 *   возврат части позиций -> вернуть их стоимость с учётом скидки, распределив по платежам;
 *   отмена оплаченного заказа -> вернуть всё, что ещё не возвращено.
 */
export function subscribeToOrderEvents(subscriber: EventSubscriber, refundOrderPayment: RefundOrderPayment): void {
  subscriber.subscribe<OrderItemsReturned>(ORDER_ITEMS_RETURNED, async (event) => {
    await refundOrderPayment.execute({
      orderId: event.orderId,
      operationId: event.returnId,
      amountMinor: event.refundMinor,
      currency: event.currency,
      reason: event.reason,
      refundEverything: false,
    });
  });

  subscriber.subscribe<OrderCancelled>(ORDER_CANCELLED, async (event) => {
    if (event.refundMinor === null) return;
    await refundOrderPayment.execute({
      orderId: event.orderId,
      operationId: cancellationOperationId(event.orderId),
      amountMinor: event.refundMinor,
      currency: event.currency,
      reason: event.reason,
      refundEverything: true,
    });
  });
}
