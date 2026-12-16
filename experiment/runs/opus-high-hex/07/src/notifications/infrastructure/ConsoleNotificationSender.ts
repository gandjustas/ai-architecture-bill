import type { NotificationSender } from '../application/ports';
import type { Notification } from '../domain/Notification';

/** Заглушка отправки: вместо письма пишет сообщение в лог. */
export class ConsoleNotificationSender implements NotificationSender {
  async send(notification: Notification): Promise<void> {
    console.log(
      `[notification:${notification.channel}] to=${notification.recipient} subject="${notification.subject}"\n${notification.body}`,
    );
  }
}
