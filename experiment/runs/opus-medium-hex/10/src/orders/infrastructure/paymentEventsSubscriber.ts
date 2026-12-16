import { EventSubscriber } from '../../shared/application/events';
import { PAYMENT_SUCCEEDED, PaymentSucceededEvent } from '../../payments/contracts';
import { RecordOrderPayment } from '../application/orderUseCases';

/**
 * Входящий адаптер событий: контекст orders засчитывает каждый успешный платёж
 * (оплата может быть частями). Зависит только от публичного контракта payments.
 */
export function subscribeOrdersToPaymentEvents(bus: EventSubscriber, recordOrderPayment: RecordOrderPayment): void {
  bus.subscribe<PaymentSucceededEvent>(PAYMENT_SUCCEEDED, (event) =>
    recordOrderPayment.execute(event.payload.orderId, event.payload.paymentId, event.payload.amount),
  );
}
