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
  /** One entry per payment that is returned; empty when nothing had been paid. */
  readonly refunds: readonly {
    readonly amountKopecks: number;
    readonly currency: Currency;
    readonly method: 'card' | 'paypal';
  }[];
}

const METHOD_NAMES = { card: 'card', paypal: 'PayPal' } as const;

export function buildOrderCancelledNotification(to: string, notice: OrderCancelledNotice): Notification {
  const lines = [`Your order ${notice.orderId} has been cancelled.`, `Reason: ${notice.reason}`];
  for (const refund of notice.refunds) {
    lines.push(
      `${formatMoney(refund.amountKopecks, refund.currency)} will be returned to you via ${METHOD_NAMES[refund.method]}.`,
    );
  }
  return { to, subject: `Order ${notice.orderId} cancelled`, body: lines.join('\n') };
}
