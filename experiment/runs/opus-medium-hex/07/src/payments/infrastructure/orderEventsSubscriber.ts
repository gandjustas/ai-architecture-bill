import { EventSubscriber } from '../../shared/application/events';
import { ORDER_CANCELLED, OrderCancelledEvent } from '../../orders/contracts';
import { RefundPayment } from '../application/useCases';

/**
 * Входящий адаптер событий: payments возвращает деньги, когда orders
 * отменяет оплаченный заказ. Зависит только от публичного контракта orders.
 */
export function subscribePaymentsToOrderEvents(bus: EventSubscriber, refundPayment: RefundPayment): void {
  bus.subscribe<OrderCancelledEvent>(ORDER_CANCELLED, async (event) => {
    const refund = event.payload.refund;
    if (!refund) return; // заказ не был оплачен — возвращать нечего
    await refundPayment.execute({
      orderId: event.payload.orderId,
      paymentId: refund.paymentId,
      amount: refund.amount,
      reason: event.payload.reason, // причину указал тот, кто отменял заказ
      initiatedBy: event.payload.cancelledBy,
    });
  });
}
