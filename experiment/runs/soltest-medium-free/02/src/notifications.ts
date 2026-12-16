import { PoolClient } from 'pg';

export async function sendCancellationNotice(
  client: PoolClient, orderId: string, recipient: string, refundedCents: string | null,
): Promise<void> {
  const cancelled = `Заказ ${orderId} отменён.`;
  const message = refundedCents === null ? cancelled : `${cancelled} Возврат: ${refundedCents} коп.`;
  await client.query(`
    INSERT INTO cancellation_notifications (order_id, recipient, message) VALUES ($1, $2, $3)
  `, [orderId, recipient, message]);
}
