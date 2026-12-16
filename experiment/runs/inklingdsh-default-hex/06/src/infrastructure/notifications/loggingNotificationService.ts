import { NotificationService } from '../../application/orders/ports/notificationService';
import { Currency } from '../../domain/shared/currency';

export interface SentNotification {
  readonly to: string;
  readonly type: string;
  readonly payload: Record<string, unknown>;
  readonly sentAt: Date;
}

/**
 * Notification stub (заглушка): logs to console and keeps an in-memory list
 * of sent notifications. Swap for a real channel (email/Telegram/webhook)
 * without touching the orders context.
 */
export class LoggingNotificationService implements NotificationService {
  readonly sent: SentNotification[] = [];

  async sendOrderCancelled(input: {
    email: string;
    orderId: string;
    currency: Currency;
    refundedAmountKopecks: number | null;
    refundId: string | null;
    reason: string;
  }): Promise<void> {
    const notification: SentNotification = {
      to: input.email,
      type: 'order_cancelled',
      payload: {
        orderId: input.orderId,
        currency: input.currency,
        refundedAmountKopecks: input.refundedAmountKopecks,
        refundId: input.refundId,
        reason: input.reason,
      },
      sentAt: new Date(),
    };
    this.sent.push(notification);
    // eslint-disable-next-line no-console
    console.log(`[notification] ${notification.type} to ${notification.to}:`, notification.payload);
  }
}
