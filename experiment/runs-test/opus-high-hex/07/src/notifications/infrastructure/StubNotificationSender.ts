import { randomUUID } from 'node:crypto';
import type { NotificationSender, OutgoingMessage } from '../application/ports';

/**
 * Заглушка почтового сервиса: ничего не отправляет наружу, а складывает
 * письма в память (и, при необходимости, пишет их в лог).
 */
export class StubNotificationSender implements NotificationSender {
  readonly sent: (OutgoingMessage & { messageId: string })[] = [];

  constructor(private readonly log: (line: string) => void = () => undefined) {}

  async send(message: OutgoingMessage): Promise<{ messageId: string }> {
    const messageId = `stub_mail_${randomUUID()}`;
    this.sent.push({ ...message, messageId });
    this.log(`[mail-stub] to=${message.to} subject="${message.subject}"`);
    return { messageId };
  }
}
