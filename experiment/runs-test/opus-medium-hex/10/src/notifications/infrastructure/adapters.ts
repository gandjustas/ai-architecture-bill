import { ORDER_CANCELLED, OrderCancelledEvent } from '../../orders/application/events';
import { EventSubscriber } from '../../shared/application/events';
import { UserDirectoryApi } from '../../users/application/user-directory-api';
import { CustomerContactsPort, NotificationSender, NotifyOrderCancelled } from '../application/notify-order-cancelled';
import { Notification } from '../domain/notification';

/** Sending stub: logs the message and keeps it in memory (an "outbox" for inspection). */
export class StubNotificationSender implements NotificationSender {
  readonly sent: Notification[] = [];

  constructor(private readonly log = false) {}

  async send(notification: Notification): Promise<void> {
    this.sent.push(notification);
    if (this.log) console.log(`[notification] to=${notification.recipient} subject="${notification.subject}"`);
  }
}

export class UsersContactsAdapter implements CustomerContactsPort {
  constructor(private readonly directory: UserDirectoryApi) {}

  async emailOf(customerId: string): Promise<string | null> {
    return (await this.directory.getContact(customerId))?.email ?? null;
  }
}

/** Subscribes notification use cases to events published by other contexts. */
export function subscribeNotifications(bus: EventSubscriber, notifyOrderCancelled: NotifyOrderCancelled): void {
  bus.subscribe<OrderCancelledEvent>(ORDER_CANCELLED, (e) =>
    notifyOrderCancelled.execute({
      orderId: e.orderId,
      customerId: e.customerId,
      totalKopecks: e.totalKopecks,
      currency: e.currency,
      reason: e.reason,
      refund: e.refund && { methods: e.refund.methods, amountKopecks: e.refund.amountKopecks, currency: e.refund.currency },
    }),
  );
}
