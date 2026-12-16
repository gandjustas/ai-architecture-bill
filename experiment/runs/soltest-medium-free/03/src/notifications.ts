import { PoolClient } from 'pg';
import { Currency, formatAmount } from './money';

export async function sendCancellationNotice(
  client: PoolClient, orderId: string, recipient: string, refundedCents: string | null, currency: Currency,
): Promise<void> {
  const cancelled = `Заказ ${orderId} отменён.`;
  const message = refundedCents === null ? cancelled : `${cancelled} Возврат: ${formatAmount(refundedCents)} ${currency}.`;
  await client.query(`
    INSERT INTO cancellation_notifications (order_id, recipient, message) VALUES ($1, $2, $3)
  `, [orderId, recipient, message]);
}
