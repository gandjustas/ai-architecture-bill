import { PoolClient } from 'pg';
import { withTransaction } from '../db';

/*
 * Customer notifications use a transactional outbox: `enqueueNotification` writes
 * a row in the same DB transaction as the business change (so a notification is
 * never lost and never sent for a rolled-back change), and the dispatcher sends
 * pending rows afterwards through a NotificationSender.
 */

export interface OutgoingMessage {
  to: string;
  subject: string;
  body: string;
}

export interface NotificationSender {
  send(message: OutgoingMessage): Promise<void>;
}

/** Stub sender: writes the message to the log instead of sending an email. */
export class LogNotificationSender implements NotificationSender {
  async send(message: OutgoingMessage): Promise<void> {
    console.log(`[notification stub] to=${message.to} subject="${message.subject}"\n${message.body}`);
  }
}

export const notificationSender: NotificationSender = new LogNotificationSender();

const MAX_ATTEMPTS = 5;

export async function enqueueNotification(
  client: PoolClient,
  userId: number,
  message: { subject: string; body: string },
): Promise<void> {
  await client.query(
    `INSERT INTO notifications (user_id, channel, recipient, subject, body)
     SELECT id, 'email', email, $2, $3 FROM users WHERE id = $1`,
    [userId, message.subject, message.body],
  );
}

/**
 * Sends up to `limit` pending notifications. SKIP LOCKED lets several service
 * instances dispatch concurrently without sending the same row twice.
 */
export async function dispatchPendingNotifications(limit = 50): Promise<number> {
  return withTransaction(async (client) => {
    const { rows } = await client.query<{ id: number; recipient: string; subject: string; body: string; attempts: number }>(
      `SELECT id, recipient, subject, body, attempts
         FROM notifications
        WHERE status = 'pending'
        ORDER BY id
        LIMIT $1
          FOR UPDATE SKIP LOCKED`,
      [limit],
    );
    let sent = 0;
    for (const n of rows) {
      try {
        await notificationSender.send({ to: n.recipient, subject: n.subject, body: n.body });
        await client.query(
          `UPDATE notifications SET status = 'sent', sent_at = now(), attempts = attempts + 1 WHERE id = $1`,
          [n.id],
        );
        sent++;
      } catch (err) {
        await client.query(
          `UPDATE notifications
              SET attempts = attempts + 1,
                  last_error = $2,
                  status = CASE WHEN attempts + 1 >= $3 THEN 'failed' ELSE 'pending' END
            WHERE id = $1`,
          [n.id, (err as Error).message, MAX_ATTEMPTS],
        );
      }
    }
    return sent;
  });
}

/** Fire-and-forget dispatch right after a commit; the periodic dispatcher retries failures. */
export function kickNotificationDispatch(): void {
  dispatchPendingNotifications().catch((err) => {
    console.error('Notification dispatch failed:', (err as Error).message);
  });
}

/** Periodic dispatcher; returns a function that stops it. */
export function startNotificationDispatcher(intervalMs = 10_000): () => void {
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    dispatchPendingNotifications()
      .catch((err) => console.error('Notification dispatch failed:', (err as Error).message))
      .finally(() => {
        running = false;
      });
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}

export function formatRub(kopecks: number): string {
  const rubles = Math.floor(kopecks / 100);
  const rest = String(kopecks % 100).padStart(2, '0');
  return `${rubles.toLocaleString('ru-RU')},${rest} ₽`;
}
