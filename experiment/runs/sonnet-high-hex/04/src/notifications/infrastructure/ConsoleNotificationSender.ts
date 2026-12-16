import { NotificationMessage } from '../domain/messages';
import { NotificationSender } from '../application/ports';

/** Заглушка отправки: ничего не отправляет, а печатает сообщение в консоль. */
export class ConsoleNotificationSender implements NotificationSender {
  async send(message: NotificationMessage): Promise<void> {
    console.log(`[notification-stub] to=${message.to} subject="${message.subject}"\n${message.body}`);
  }
}
