import { EventSubscriber } from '../../shared/application/events';
import { PAYMENT_SUCCEEDED, PaymentSucceededEvent } from '../../payments/contracts';
import { MarkOrderPaid } from '../application/orderUseCases';

/**
 * Входящий адаптер событий: контекст orders реагирует на успешную оплату.
 * Зависит только от публичного контракта payments, а не от его домена.
 */
export function subscribeOrdersToPaymentEvents(bus: EventSubscriber, markOrderPaid: MarkOrderPaid): void {
  bus.subscribe<PaymentSucceededEvent>(PAYMENT_SUCCEEDED, (event) =>
    markOrderPaid.execute(event.payload.orderId, event.payload.paymentId),
  );
}
