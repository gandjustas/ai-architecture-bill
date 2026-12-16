import { EventBus, Logger } from '../../shared/kernel/ports';
import { ORDER_CANCELLED, OrderCancelled } from '../../orders/public-events';
import { orderCancelledMessage } from '../domain/messages';
import { ContactDirectory, NotificationSender } from './ports';

/**
 * Уведомления покупателю по событиям заказов. Отправка - «лучшее из возможного»:
 * сбой уведомления логируется и не отменяет бизнес-операцию, которая его вызвала.
 */
export class OrderNotificationHandlers {
  constructor(
    private readonly contacts: ContactDirectory,
    private readonly sender: NotificationSender,
    private readonly logger: Logger,
  ) {}

  register(bus: EventBus): void {
    bus.subscribe<OrderCancelled>(ORDER_CANCELLED, (event) => this.onOrderCancelled(event));
  }

  private async onOrderCancelled(event: OrderCancelled): Promise<void> {
    try {
      const contact = await this.contacts.findContact(event.customerId);
      if (!contact) return;
      await this.sender.send(
        orderCancelledMessage({
          to: contact.email,
          customerName: contact.name,
          orderId: event.orderId,
          currency: event.currency,
          refundedKopecks: event.refundedKopecks,
          reason: event.reason,
        }),
      );
    } catch (error) {
      this.logger.error(`Failed to send cancellation notification for order ${event.orderId}`, error);
    }
  }
}
