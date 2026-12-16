import { Money, MoneyDto } from '../../shared/domain/money';
import { TransactionRunner } from '../../shared/application/ports';
import { Notification, NotificationTemplates, PaymentMethodLabel } from '../domain/notification';
import { NotificationSender, RecipientDirectory } from './ports';

/**
 * Базовая логика: найти получателя и отправить письмо ТОЛЬКО после фиксации
 * транзакции, чтобы покупатель не получил уведомление об откатившейся операции.
 */
abstract class NotifyCustomer {
  constructor(
    private readonly recipients: RecipientDirectory,
    private readonly sender: NotificationSender,
    private readonly tx: TransactionRunner,
  ) {}

  protected async notify(customerId: string, build: (email: string) => Notification): Promise<void> {
    const email = await this.recipients.emailOf(customerId);
    if (!email) return; // пользователь удалён — уведомлять некого
    const notification = build(email);
    await this.tx.afterCommit(() => this.sender.send(notification));
  }
}

export class NotifyOrderCancelled extends NotifyCustomer {
  execute(input: { customerId: string; orderId: string; reason: string; refundExpected: boolean }): Promise<void> {
    return this.notify(input.customerId, (email) =>
      NotificationTemplates.orderCancelled(email, input.orderId, input.reason, input.refundExpected),
    );
  }
}

export class NotifyRefundIssued extends NotifyCustomer {
  execute(input: {
    customerId: string;
    orderId: string;
    amount: MoneyDto;
    method: PaymentMethodLabel;
    reason: string;
  }): Promise<void> {
    return this.notify(input.customerId, (email) =>
      NotificationTemplates.refundIssued(email, input.orderId, Money.fromDto(input.amount), input.method, input.reason),
    );
  }
}
