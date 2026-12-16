import { NotificationInput, NotificationSender } from '../application/ports/notification-sender';

/**
 * Adapter: notification sending stub. "Sends" by logging to the console and
 * keeping the message in memory. Replacing it with an email/push provider
 * adapter does not touch the notifications application layer.
 */
export class StubNotificationSender implements NotificationSender {
  private readonly sent: NotificationInput[] = [];

  async send(input: NotificationInput): Promise<void> {
    this.sent.push({ ...input });
    console.log(`[notifications] -> user=${input.userId} subject="${input.subject}"`);
    console.log(`[notifications] ${input.body}`);
  }
}
