import { query } from "./db";

/**
 * Заглушка отправки уведомлений покупателю.
 * Реальной отправки нет: сообщение логируется и сохраняется в таблицу notifications.
 */
export interface SendNoticeResult {
  sent: true;
  id: number;
  to: string;
}

export async function sendOrderCancellationNotice(
  userId: number,
  orderId: number,
  email: string,
  refunded: boolean
): Promise<SendNoticeResult> {
  const message = refunded
    ? `Order #${orderId} has been cancelled. The payment was refunded via the original payment provider.`
    : `Order #${orderId} has been cancelled.`;
  // заглука: в реальном сервисе здесь была бы отправка email/push
  console.log(`[notification:stub] to=${email}: ${message}`);
  const result = await query(
    "INSERT INTO notifications (user_id, order_id, type, message) VALUES ($1, $2, 'order_cancelled', $3) RETURNING id",
    [userId, orderId, message]
  );
  return { sent: true, id: result.rows[0].id, to: email };
}