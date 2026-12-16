import type { Clock, IdGenerator } from '../../shared/application/ports';
import type { Actor } from '../../shared/domain/Actor';
import type { Currency } from '../../shared/domain/money';
import { Notification } from '../domain/Notification';
import type { NotificationRepository } from '../domain/NotificationRepository';
import { orderCancelledMessage } from '../domain/messages';
import type { NotificationSender, RecipientDirectory } from './ports';

export interface NotificationDto {
  id: string;
  topic: string;
  channel: 'email';
  address: string;
  subject: string;
  body: string;
  status: 'pending' | 'sent' | 'failed';
  createdAt: string;
  sentAt: string | null;
}

function toDto(n: Notification): NotificationDto {
  return {
    id: n.id,
    topic: n.topic,
    channel: n.channel,
    address: n.address,
    subject: n.subject,
    body: n.body,
    status: n.status,
    createdAt: n.createdAt.toISOString(),
    sentAt: n.sentAt?.toISOString() ?? null,
  };
}

/** Что контекст notifications должен знать об отменённом заказе (свой входной контракт). */
export interface OrderCancelledNotice {
  readonly orderId: string;
  readonly customerId: string;
  readonly totalKopecks: number;
  readonly currency: Currency;
  readonly cancelledBy: 'customer' | 'admin';
  readonly reason: string;
  /** Возвраты всех успешных платежей; пусто — заказ не оплачивался. */
  readonly refunds: readonly { readonly amountKopecks: number; readonly currency: Currency; readonly method: string }[];
  readonly items: readonly { readonly productName: string; readonly quantity: number }[];
}

export class NotifyOrderCancelled {
  constructor(
    private readonly recipients: RecipientDirectory,
    private readonly sender: NotificationSender,
    private readonly notifications: NotificationRepository,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  async execute(notice: OrderCancelledNotice): Promise<NotificationDto | null> {
    const recipient = await this.recipients.findRecipient(notice.customerId);
    if (!recipient) return null;

    const notification = Notification.compose({
      id: this.ids.next(),
      recipientId: notice.customerId,
      address: recipient.email,
      topic: 'order_cancelled',
      message: orderCancelledMessage({ recipientName: recipient.name, ...notice }),
      now: this.clock.now(),
    });
    try {
      const { messageId } = await this.sender.send({ to: notification.address, subject: notification.subject, body: notification.body });
      notification.markSent(messageId, this.clock.now());
    } catch (error) {
      notification.markFailed(error instanceof Error ? error.message : String(error));
    }
    await this.notifications.save(notification);
    return toDto(notification);
  }
}

export class ListMyNotifications {
  constructor(private readonly notifications: NotificationRepository) {}

  async execute(actor: Actor): Promise<NotificationDto[]> {
    return (await this.notifications.listByRecipient(actor.userId)).map(toDto);
  }
}
