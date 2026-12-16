import { pool } from './db';

// Stub sender: "delivery" is recording the message in the notifications outbox.
export async function notifyOrderCancelled(
  userId: number,
  orderId: number,
  refundedKopecks: number,
  refundTransactionIds: string[],
  reason: string
): Promise<void> {
  const refundPart =
    refundTransactionIds.length > 0
      ? ` Refund of ${refundedKopecks} kopecks issued (${refundTransactionIds.join(', ')}).`
      : '';
  const message = `Order #${orderId} cancelled. Reason: ${reason}.${refundPart}`;
  try {
    await pool.query(
      'INSERT INTO notifications (user_id, order_id, message) VALUES ($1, $2, $3)',
      [userId, orderId, message]
    );
  } catch (err) {
    console.error('failed to send cancellation notification', err);
  }
}