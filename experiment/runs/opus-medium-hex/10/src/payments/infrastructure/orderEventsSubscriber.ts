import { EventSubscriber } from '../../shared/application/events';
import { parseRegion } from '../../shared/domain/region';
import {
  ORDER_CANCELLED,
  ORDER_ITEMS_RETURNED,
  OrderCancelledEvent,
  OrderItemsReturnedEvent,
} from '../../orders/contracts';
import { cancellationRefundKey, itemsReturnRefundKey, RefundPayment } from '../application/useCases';

/**
 * Входящий адаптер событий: payments возвращает деньги, когда orders отменяет заказ
 * или оформляет возврат части позиций. Деньги возвращаются по каждому указанному
 * платежу (оплата могла быть частями и разными способами), каждый — через своего
 * провайдера. Всё в транзакции orders: отказ по любому возврату откатывает и остальные,
 * и саму отмену / возврат позиций. Зависит только от публичного контракта orders.
 */
export function subscribePaymentsToOrderEvents(bus: EventSubscriber, refundPayment: RefundPayment): void {
  bus.subscribe<OrderCancelledEvent>(ORDER_CANCELLED, async (event) => {
    for (const refund of event.payload.refunds) {
      await refundPayment.execute({
        orderId: event.payload.orderId,
        paymentId: refund.paymentId,
        amount: refund.amount,
        requestKey: cancellationRefundKey(event.payload.orderId, refund.paymentId),
        reason: event.payload.reason, // причину указал тот, кто отменял заказ
        initiatedBy: event.payload.cancelledBy,
        orderRegion: parseRegion(event.payload.deliveryRegion),
      });
    }
  });

  bus.subscribe<OrderItemsReturnedEvent>(ORDER_ITEMS_RETURNED, async (event) => {
    for (const refund of event.payload.refunds) {
      await refundPayment.execute({
        orderId: event.payload.orderId,
        paymentId: refund.paymentId,
        amount: refund.amount,
        requestKey: itemsReturnRefundKey(event.payload.returnId, refund.paymentId),
        reason: event.payload.reason,
        initiatedBy: event.payload.initiatedBy,
        orderRegion: parseRegion(event.payload.deliveryRegion),
      });
    }
  });
}
