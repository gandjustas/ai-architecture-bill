import { NotificationSender } from '../application/ports';
import { Notification } from '../domain/order-cancelled-message';

/** Notification stub: "sends" by writing to the log. */
export class LoggingNotificationSender implements NotificationSender {
  async send(notification: Notification): Promise<void> {
    console.info(`[notification] to=${notification.to} subject="${notification.subject}"`);
  }
}
