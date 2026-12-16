import type { TransactionManager } from '../../shared/application/ports';
import type { Currency } from '../../shared/domain/Currency';
import { formatMoney, Notification } from '../domain/Notification';
import type { NotificationSender, RecipientDirectory } from './ports';

export interface OrderCancelledNotice {
  readonly orderId: string;
  readonly customerId: string;
  /** Сумма возврата (все полученные платежи) в минимальных единицах валюты заказа; null, если денег не поступало. */
  readonly refundMinor: number | null;
  readonly currency: Currency;
  readonly cancelledBy: 'customer' | 'admin';
  /** Причина отмены, указанная тем, кто отменял. */
  readonly reason: string;
}

/**
 * Уведомляет покупателя об отмене заказа (и о возврате денег, если заказ был оплачен).
 * Отправка откладывается до фиксации транзакции отмены: если отмена или возврат
 * откатятся, письмо не уйдёт.
 */
export class NotifyOrderCancelled {
  constructor(
    private readonly recipients: RecipientDirectory,
    private readonly sender: NotificationSender,
    private readonly tx: TransactionManager,
  ) {}

  async execute(notice: OrderCancelledNotice): Promise<void> {
    const email = await this.recipients.findEmail(notice.customerId);
    if (!email) return;

    const lines = [
      notice.cancelledBy === 'admin'
        ? `Ваш заказ ${notice.orderId} отменён магазином.`
        : `Ваш заказ ${notice.orderId} отменён по вашему запросу.`,
      `Причина отмены: ${notice.reason}`,
    ];
    if (notice.refundMinor !== null) {
      lines.push(
        `Возврат ${formatMoney(notice.refundMinor, notice.currency)} оформлен: каждый платёж по заказу возвращается тем же способом, которым был сделан.`,
        'Срок зачисления зависит от вашего банка или PayPal.',
      );
    }

    const notification = Notification.email({
      to: email,
      subject: `Заказ ${notice.orderId} отменён`,
      body: lines.join('\n'),
    });
    this.tx.afterCommit(() => this.sender.send(notification));
  }
}
