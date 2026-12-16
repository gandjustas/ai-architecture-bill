import { pool, Queryable } from '../db';

/**
 * ЗАГЛУШКА отправки e-mail: ничего не отправляет, только пишет в лог.
 * Для проверки сценария ошибки: адреса на @fail.test приводят к исключению.
 */
async function sendEmailStub(to: string, subject: string, body: string): Promise<void> {
  if (to.endsWith('@fail.test')) {
    throw new Error('Заглушка почты: доставка отклонена');
  }
  console.log(`[email stub] to=${to} subject="${subject}"\n${body}`);
}

export function formatRub(kopecks: number): string {
  const rub = Math.floor(kopecks / 100);
  const kop = String(kopecks % 100).padStart(2, '0');
  return `${rub}.${kop} ₽`;
}

export interface NewNotification {
  userId: number;
  orderId: number;
  type: string;
  subject: string;
  body: string;
}

/** Ставит уведомление в очередь (вызывать внутри транзакции события). Возвращает id. */
export async function queueNotification(db: Queryable, n: NewNotification): Promise<number> {
  const { rows } = await db.query(
    `INSERT INTO notifications (user_id, order_id, type, subject, body)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [n.userId, n.orderId, n.type, n.subject, n.body],
  );
  return rows[0].id;
}

/**
 * Отправляет поставленное в очередь уведомление. Вызывать ПОСЛЕ коммита транзакции события.
 * Никогда не бросает исключений: сбой отправки не должен откатывать или ломать бизнес-операцию.
 */
export async function dispatchNotification(id: number): Promise<void> {
  try {
    const { rows } = await pool.query(
      `SELECT n.subject, n.body, u.email
       FROM notifications n JOIN users u ON u.id = n.user_id
       WHERE n.id = $1 AND n.status <> 'sent'`,
      [id],
    );
    const n = rows[0];
    if (!n) return;
    try {
      await sendEmailStub(n.email, n.subject, n.body);
      await pool.query(
        `UPDATE notifications SET status = 'sent', attempts = attempts + 1, sent_at = now(), last_error = NULL
         WHERE id = $1`,
        [id],
      );
    } catch (err) {
      await pool.query(
        `UPDATE notifications SET status = 'failed', attempts = attempts + 1, last_error = $2 WHERE id = $1`,
        [id, err instanceof Error ? err.message : String(err)],
      );
    }
  } catch (err) {
    console.error('Не удалось обработать уведомление', id, err);
  }
}

export async function listNotifications(userId: number, limit: number, offset: number) {
  const { rows } = await pool.query(
    `SELECT id, order_id, type, subject, body, status, created_at, sent_at
     FROM notifications WHERE user_id = $1 ORDER BY id DESC LIMIT $2 OFFSET $3`,
    [userId, limit, offset],
  );
  return rows.map((r) => ({
    id: r.id,
    orderId: r.order_id,
    type: r.type,
    subject: r.subject,
    body: r.body,
    status: r.status,
    createdAt: r.created_at.toISOString(),
    sentAt: r.sent_at ? r.sent_at.toISOString() : null,
  }));
}
