import { Currency, formatMoney } from '../../shared/kernel/money';

export interface Notification {
  readonly to: string;
  readonly subject: string;
  readonly body: string;
}

export interface OrderCancelledNotice {
  readonly orderId: string;
  /** Why the order was cancelled, as stated by whoever cancelled it. */
  readonly reason: string;
  readonly refund: {
    readonly amountKopecks: number;
    readonly currency: Currency;
    readonly method: 'card' | 'paypal';
  } | null;
}

const METHOD_NAMES = { card: 'card', paypal: 'PayPal' } as const;

export function buildOrderCancelledNotification(to: string, notice: OrderCancelledNotice): Notification {
  const lines = [`Your order ${notice.orderId} has been cancelled.`, `Reason: ${notice.reason}`];
  if (notice.refund) {
    lines.push(
      `${formatMoney(notice.refund.amountKopecks, notice.refund.currency)} will be returned to you via ${METHOD_NAMES[notice.refund.method]}.`,
    );
  }
  return { to, subject: `Order ${notice.orderId} cancelled`, body: lines.join('\n') };
}
