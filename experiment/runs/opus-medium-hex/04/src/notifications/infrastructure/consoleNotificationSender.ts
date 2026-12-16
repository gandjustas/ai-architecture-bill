import { NotificationSender } from '../application/ports';
import { Notification } from '../domain/notification';

/** Заглушка отправки: пишет письмо в лог и хранит последние отправленные (для тестов). */
export class ConsoleNotificationSender implements NotificationSender {
  readonly sent: Notification[] = [];

  constructor(private readonly log: (line: string) => void = (line) => console.log(line)) {}

  async send(notification: Notification): Promise<void> {
    this.sent.push(notification);
    if (this.sent.length > 100) this.sent.shift();
    this.log(`[email → ${notification.recipientEmail}] ${notification.subject}: ${notification.body}`);
  }
}
