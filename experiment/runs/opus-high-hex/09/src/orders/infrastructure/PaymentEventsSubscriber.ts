import { PAYMENT_SUCCEEDED, type PaymentSucceeded } from '../../payments/contracts/events';
import type { EventSubscriber } from '../../shared/application/ports';
import type { MarkOrderPaid } from '../application/MarkOrderPaid';

/** Входящий адаптер: событие контекста payments -> use case контекста orders. */
export function subscribeToPaymentEvents(subscriber: EventSubscriber, markOrderPaid: MarkOrderPaid): void {
  subscriber.subscribe<PaymentSucceeded>(PAYMENT_SUCCEEDED, (event) =>
    markOrderPaid.execute({
      orderId: event.orderId,
      paymentId: event.paymentId,
      amountMinor: event.amountMinor,
      currency: event.currency,
    }),
  );
}
