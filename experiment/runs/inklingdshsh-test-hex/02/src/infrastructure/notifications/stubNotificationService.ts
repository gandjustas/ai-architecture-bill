import type {
  NotificationService,
  OrderCancelledNotification,
} from '../../contexts/orders/ports/notificationService.js';

/** Stub notification service: records every notification in memory instead of
 *  sending it (real delivery is an infrastructure concern). */
export class StubNotificationService implements NotificationService {
  /** Every notification sent so far — read-only observability for the smoke test. */
  readonly sent: OrderCancelledNotification[] = [];

  async sendOrderCancelled(notification: OrderCancelledNotification): Promise<void> {
    this.sent.push(structuredClone(notification));
  }
}
