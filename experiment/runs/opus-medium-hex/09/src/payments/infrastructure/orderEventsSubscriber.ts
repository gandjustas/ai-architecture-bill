import { EventSubscriber } from '../../shared/application/events';
import { parseRegion } from '../../shared/domain/region';
import { ORDER_CANCELLED, OrderCancelledEvent } from '../../orders/contracts';
import { RefundPayment } from '../application/useCases';

/**
 * Входящий адаптер событий: payments возвращает деньги, когда orders отменяет заказ.
 * Возвращается КАЖДЫЙ успешный платёж (оплата могла быть частями и разными способами),
 * каждый — через своего провайдера. Всё в транзакции отмены: отказ по любому возврату
 * откатывает и остальные, и саму отмену. Зависит только от публичного контракта orders.
 */
export function subscribePaymentsToOrderEvents(bus: EventSubscriber, refundPayment: RefundPayment): void {
  bus.subscribe<OrderCancelledEvent>(ORDER_CANCELLED, async (event) => {
    for (const refund of event.payload.refunds) {
      await refundPayment.execute({
        orderId: event.payload.orderId,
        paymentId: refund.paymentId,
        amount: refund.amount,
        reason: event.payload.reason, // причину указал тот, кто отменял заказ
        initiatedBy: event.payload.cancelledBy,
        orderRegion: parseRegion(event.payload.deliveryRegion),
      });
    }
  });
}
