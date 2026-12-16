import { validation } from '../../shared/domain/errors';

export interface Notification {
  recipient: string;
  subject: string;
  body: string;
}

const formatRub = (kopecks: number) => `${Math.floor(kopecks / 100)}.${String(kopecks % 100).padStart(2, '0')} RUB`;

/** Builds the customer message about a cancelled order. */
export function orderCancelledNotification(params: {
  recipient: string;
  orderId: string;
  totalKopecks: number;
  refund: { method: string; amountKopecks: number } | null;
}): Notification {
  if (!params.recipient) throw validation('recipient is required');
  const lines = [`Your order ${params.orderId} for ${formatRub(params.totalKopecks)} has been cancelled.`];
  if (params.refund) {
    lines.push(`A refund of ${formatRub(params.refund.amountKopecks)} has been issued via ${params.refund.method}.`);
  }
  return { recipient: params.recipient, subject: `Order ${params.orderId} cancelled`, body: lines.join('\n') };
}
