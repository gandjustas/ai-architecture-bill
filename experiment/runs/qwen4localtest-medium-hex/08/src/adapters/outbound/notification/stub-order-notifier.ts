import { OrderNotifier } from '../../../domain/orders/ports';
import { Currency } from '../../../domain/shared/currency';

export interface SentNotification {
  userId: string;
  orderId: string;
  totalCents: number;
  currency: Currency;
  refunded: boolean;
  reason: string;
  message: string;
  sentAt: Date;
}

/**
 * Stub notification sender (заглушка отправки уведомлений).
 *
 * In a real system this adapter would send e-mail/SMS/push messages.
 * The stub records messages in memory so tests can inspect them;
 * it also logs every notification.
 */
export class StubOrderNotifier implements OrderNotifier {
  readonly sent: SentNotification[] = [];

  async notifyOrderCancelled(input: {
    userId: string;
    orderId: string;
    totalCents: number;
    currency: Currency;
    refunded: boolean;
    reason: string;
  }): Promise<void> {
    const refundPart = input.refunded
      ? ` ${input.totalCents} ${input.currency} were refunded.`
      : '';
    const message = `Order ${input.orderId} has been cancelled. Reason: ${input.reason}.${refundPart}`;
    console.log(`[stub-notifier] to user ${input.userId}: ${message}`);
    this.sent.push({ ...input, message, sentAt: new Date() });
  }

  /** Test helper: notifications sent to a specific user. */
  notificationsFor(userId: string): SentNotification[] {
    return this.sent.filter((notification) => notification.userId === userId);
  }
}