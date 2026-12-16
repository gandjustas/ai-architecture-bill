import { pool } from './db';

// Stub sender: "delivery" is recording the message in the notifications outbox.
export async function notifyOrderCancelled(
  userId: number,
  orderId: number,
  totalKopecks: number,
  refundTransactionId: string | null
): Promise<void> {
  const message = refundTransactionId
    ? `Order #${orderId} cancelled. Refund of ${totalKopecks} kopecks issued (refund ${refundTransactionId}).`
    : `Order #${orderId} cancelled.`;
  try {
    await pool.query(
      'INSERT INTO notifications (user_id, order_id, message) VALUES ($1, $2, $3)',
      [userId, orderId, message]
    );
  } catch (err) {
    console.error('failed to send cancellation notification', err);
  }
}