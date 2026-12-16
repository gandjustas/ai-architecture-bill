export interface Notification {
  readonly to: string;
  readonly subject: string;
  readonly body: string;
}

export interface OrderCancelledNotice {
  readonly orderId: string;
  readonly refund: {
    readonly amountKopecks: number;
    readonly method: 'card' | 'paypal';
  } | null;
}

const METHOD_NAMES = { card: 'card', paypal: 'PayPal' } as const;

export function formatRoubles(kopecks: number): string {
  const whole = Math.floor(kopecks / 100);
  const fraction = String(kopecks % 100).padStart(2, '0');
  return `${whole}.${fraction} RUB`;
}

export function buildOrderCancelledNotification(to: string, notice: OrderCancelledNotice): Notification {
  const lines = [`Your order ${notice.orderId} has been cancelled.`];
  if (notice.refund) {
    lines.push(
      `${formatRoubles(notice.refund.amountKopecks)} will be returned to you via ${METHOD_NAMES[notice.refund.method]}.`,
    );
  }
  return { to, subject: `Order ${notice.orderId} cancelled`, body: lines.join('\n') };
}
