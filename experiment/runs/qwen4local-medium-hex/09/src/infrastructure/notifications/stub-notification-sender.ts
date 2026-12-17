import { NotificationSender } from '../../contexts/orders/application/ports';

/**
 * Infrastructure: заглушка отправки уведомлений покупателю.
 * В реальной системе здесь был бы email/push-провайдер; заглушка просто
 * логирует уведомление и хранит его в памяти (можно смотреть в тестах/отладке).
 */
export class StubNotificationSender implements NotificationSender {
  /** «Входящие» уведомления — для отладки и тестов. */
  readonly outbox: { userId: string; orderId: string; message: string; sentAt: Date }[] = [];

  async send(input: { userId: string; orderId: string; message: string }): Promise<void> {
    // Эмуляция отправки (в реальной жизни — сетевой вызов).
    await new Promise((resolve) => setTimeout(resolve, 10));
    this.outbox.push({ ...input, sentAt: new Date() });
    console.log(`[уведомление] пользователю ${input.userId} по заказу ${input.orderId}: ${input.message}`);
  }
}
