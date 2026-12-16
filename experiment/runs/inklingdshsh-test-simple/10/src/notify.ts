import { pool } from './db';

// Уведомления покупателю — заглушка отправки (запись в таблицу notifications).

interface Queryable {
  query: (text: string, params?: any[]) => Promise<any>;
}

export async function sendNotification(
  email: string,
  subject: string,
  body: string,
  orderId?: number,
  queryable: Queryable = pool
): Promise<void> {
  await queryable.query(
    'insert into notifications (order_id, email, subject, body) values ($1, $2, $3, $4)',
    [orderId ?? null, email, subject, body]
  );
  console.log(`[notify] to=${email} subject="${subject}"`);
}
