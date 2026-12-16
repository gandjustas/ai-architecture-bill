import { ValidationError } from '../../../../shared/domain/errors';
import { DomainEvent } from '../../../../shared/domain/events';
import { ORDER_CANCELED_EVENT } from '../../../orders/application/events/order-canceled';
import { NotificationSender } from '../ports/notification-sender';

/**
 * Event handler: sends the buyer a notification when their order is canceled.
 * Integration contract: the event name constant and the payload shape
 * (orderId, userId, refundKopecks). The message text differs for cancellations
 * with and without a refund.
 */
export class OnOrderCanceled {
  static readonly eventName = ORDER_CANCELED_EVENT;

  constructor(private readonly sender: NotificationSender) {}

  async handle(event: DomainEvent): Promise<void> {
    const orderId = event.payload['orderId'];
    const userId = event.payload['userId'];
    const refundKopecks = event.payload['refundKopecks'];
    if (typeof orderId !== 'string' || typeof userId !== 'string') {
      throw new ValidationError(`Malformed "${ORDER_CANCELED_EVENT}" event: orderId/userId are missing`);
    }
    if (refundKopecks !== null && typeof refundKopecks !== 'number') {
      throw new ValidationError(`Malformed "${ORDER_CANCELED_EVENT}" event: refundKopecks is invalid`);
    }

    if (typeof refundKopecks === 'number') {
      await this.sender.send({
        userId,
        subject: 'Order canceled — refund issued',
        body:
          `Your order ${orderId} was canceled. ` +
          `A refund of ${(refundKopecks / 100).toFixed(2)} RUB has been issued ` +
          `to your original payment method.`,
      });
      return;
    }

    await this.sender.send({
      userId,
      subject: 'Order canceled',
      body: `Your order ${orderId} was canceled.`,
    });
  }
}
