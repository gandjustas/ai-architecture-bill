import { PoolClient } from 'pg';
import { pool } from './db';

/**
 * Уведомления покупателю через outbox:
 *  - enqueueNotification вызывается внутри бизнес-транзакции, поэтому уведомление
 *    появляется тогда и только тогда, когда изменение зафиксировано;
 *  - dispatchPendingNotifications отправляет записи после коммита и периодически в фоне,
 *    так что сбой отправки не теряет уведомление.
 */

export interface OutgoingMessage {
  to: string;
  subject: string;
  body: string;
}

export interface NotificationSender {
  send(message: OutgoingMessage): Promise<void>;
}

/** Заглушка отправки: пишет письмо в лог. */
export class LogNotificationSender implements NotificationSender {
  async send(message: OutgoingMessage): Promise<void> {
    console.log(`[notification] to=${message.to} subject="${message.subject}"\n${message.body}`);
  }
}

export const notificationSender: NotificationSender = new LogNotificationSender();

const MAX_ATTEMPTS = 5;

export async function enqueueNotification(
  client: PoolClient,
  userId: number,
  subject: string,
  body: string,
): Promise<void> {
  await client.query(
    `INSERT INTO notifications (user_id, recipient, subject, body)
     SELECT id, email, $2, $3 FROM users WHERE id = $1`,
    [userId, subject, body],
  );
}

/** Отправляет ожидающие уведомления. Безопасно для параллельного запуска (SKIP LOCKED). */
export async function dispatchPendingNotifications(limit = 50): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const batch = await client.query<{ id: number; recipient: string; subject: string; body: string; attempts: number }>(
      `SELECT id, recipient, subject, body, attempts FROM notifications
       WHERE status = 'pending' ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED`,
      [limit],
    );
    for (const n of batch.rows) {
      try {
        await notificationSender.send({ to: n.recipient, subject: n.subject, body: n.body });
        await client.query(
          `UPDATE notifications SET status = 'sent', sent_at = now(), attempts = attempts + 1 WHERE id = $1`,
          [n.id],
        );
      } catch (err) {
        const attempts = n.attempts + 1;
        await client.query(
          `UPDATE notifications SET attempts = $2, last_error = $3, status = $4 WHERE id = $1`,
          [n.id, attempts, String(err).slice(0, 1000), attempts >= MAX_ATTEMPTS ? 'failed' : 'pending'],
        );
      }
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/** Запуск после коммита, не блокируя ответ клиенту. */
export function dispatchSoon(): void {
  setImmediate(() => {
    dispatchPendingNotifications().catch((err) => console.error('Notification dispatch failed', err));
  });
}

export function startNotificationWorker(intervalMs = 30_000): () => void {
  const timer = setInterval(() => {
    dispatchPendingNotifications().catch((err) => console.error('Notification dispatch failed', err));
  }, intervalMs);
  return () => clearInterval(timer);
}
