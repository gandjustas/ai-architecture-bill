import { validation } from '../../shared/domain/errors';
import { formatMoney } from '../../shared/domain/money';

export interface Notification {
  recipient: string;
  subject: string;
  body: string;
}


/** Builds the customer message about a cancelled order. */
export function orderCancelledNotification(params: {
  recipient: string;
  orderId: string;
  totalKopecks: number;
  currency: string;
  reason: string;
  refund: { methods: string[]; amountKopecks: number; currency: string } | null;
}): Notification {
  if (!params.recipient) throw validation('recipient is required');
  const lines = [`Your order ${params.orderId} for ${formatMoney(params.totalKopecks, params.currency)} has been cancelled.`, `Reason: ${params.reason}`];
  if (params.refund) {
    lines.push(`A refund of ${formatMoney(params.refund.amountKopecks, params.refund.currency)} has been issued via ${params.refund.methods.join(', ')}.`);
  }
  return { recipient: params.recipient, subject: `Order ${params.orderId} cancelled`, body: lines.join('\n') };
}
