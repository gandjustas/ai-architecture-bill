import { ValidationError } from '../../../../shared/domain/errors';
import { DomainEvent } from '../../../../shared/domain/events';
import { formatMoney, isCurrency } from '../../../../shared/domain/money';
import { ORDER_CANCELED_EVENT } from '../../../orders/application/events/order-canceled';
import { NotificationSender } from '../ports/notification-sender';

/**
 * Event handler: sends the buyer a notification when their order is canceled.
 * Integration contract: the event name constant and the payload shape
 * (orderId, userId, currency, totalMinor, refundMinor, reason). Amounts are
 * formatted in the order's currency; the message always includes the
 * cancellation reason provided by whoever canceled the order.
 */
export class OnOrderCanceled {
  static readonly eventName = ORDER_CANCELED_EVENT;

  constructor(private readonly sender: NotificationSender) {}

  async handle(event: DomainEvent): Promise<void> {
    const orderId = event.payload['orderId'];
    const userId = event.payload['userId'];
    const currency = event.payload['currency'];
    const totalMinor = event.payload['totalMinor'];
    const refundMinor = event.payload['refundMinor'];
    const reason = event.payload['reason'];
    if (typeof orderId !== 'string' || typeof userId !== 'string') {
      throw new ValidationError(`Malformed "${ORDER_CANCELED_EVENT}" event: orderId/userId are missing`);
    }
    if (!isCurrency(currency) || typeof totalMinor !== 'number') {
      throw new ValidationError(`Malformed "${ORDER_CANCELED_EVENT}" event: currency/totalMinor are invalid`);
    }
    if (refundMinor !== null && typeof refundMinor !== 'number') {
      throw new ValidationError(`Malformed "${ORDER_CANCELED_EVENT}" event: refundMinor is invalid`);
    }
    if (typeof reason !== 'string' || reason.length === 0) {
      throw new ValidationError(`Malformed "${ORDER_CANCELED_EVENT}" event: reason is missing`);
    }

    if (typeof refundMinor === 'number') {
      await this.sender.send({
        userId,
        subject: 'Order canceled — refund issued',
        body:
          `Your order ${orderId} (${formatMoney(totalMinor, currency)}) was canceled. ` +
          `Reason: "${reason}". ` +
          `A refund of ${formatMoney(refundMinor, currency)} has been issued ` +
          `to your original payment method.`,
      });
      return;
    }

    await this.sender.send({
      userId,
      subject: 'Order canceled',
      body: `Your order ${orderId} (${formatMoney(totalMinor, currency)}) was canceled. Reason: "${reason}".`,
    });
  }
}
