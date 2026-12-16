import type { PoolClient } from 'pg';
import { pool } from './db.js';

export type NotificationType = 'order_cancelled' | 'order_cancelled_refunded';

export interface NotificationInput {
  order_id: number;
  recipient_email: string;
  type: NotificationType;
  message: string;
}

/**
 * Заглушка отправки уведомлений покупателю.
 * Записывает уведомление в таблицу notifications (отправка почтового/пуш-канала — внешняя система).
 */
export async function notifyBuyer(
  input: NotificationInput,
  client?: PoolClient,
): Promise<{ status: 'sent' }> {
  const executor = client ?? pool;
  await executor.query(
    'INSERT INTO notifications (order_id, recipient_email, type, message) VALUES ($1, $2, $3, $4)',
    [input.order_id, input.recipient_email, input.type, input.message],
  );
  // По сути — лог «отправки» в заглушке:
  // console.log(`[notification] ${input.recipient_email}: ${input.message}`);
  return { status: 'sent' };
}
