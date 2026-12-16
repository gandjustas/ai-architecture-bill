import { PoolClient } from 'pg';
import { Currency, formatAmount } from './money';

export async function sendCancellationNotice(
  client: PoolClient, orderId: string, refundedCents: string | null, currency: Currency, reason: string,
): Promise<void> {
  const cancelled = `Заказ ${orderId} отменён. Причина: ${reason}`;
  const message = refundedCents === null ? cancelled : `${cancelled}\nВозврат: ${formatAmount(refundedCents)} ${currency}.`;
  await client.query(`
    INSERT INTO cancellation_notifications (order_id, recipient, message)
    SELECT o.id, u.email, $2 FROM orders o JOIN users u ON u.id = o.user_id WHERE o.id = $1
  `, [orderId, message]);
}
