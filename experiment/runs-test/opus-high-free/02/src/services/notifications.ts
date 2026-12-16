import type { Pool, PoolClient } from 'pg';
import { withTransaction } from '../db';
import type { Notifier } from '../notifications/notifier';

export const MAX_NOTIFICATION_ATTEMPTS = 5;

export interface Notification {
  id: number;
  userId: number;
  orderId: number | null;
  kind: string;
  recipient: string;
  subject: string;
  body: string;
  status: 'pending' | 'sent' | 'failed';
  attempts: number;
  createdAt: string;
  sentAt: string | null;
}

interface NotificationRow {
  id: number;
  user_id: number;
  order_id: number | null;
  kind: string;
  recipient: string;
  subject: string;
  body: string;
  status: 'pending' | 'sent' | 'failed';
  attempts: number;
  last_error: string | null;
  created_at: Date;
  sent_at: Date | null;
}

const toNotification = (r: NotificationRow): Notification => ({
  id: r.id,
  userId: r.user_id,
  orderId: r.order_id,
  kind: r.kind,
  recipient: r.recipient,
  subject: r.subject,
  body: r.body,
  status: r.status,
  attempts: r.attempts,
  createdAt: r.created_at.toISOString(),
  sentAt: r.sent_at ? r.sent_at.toISOString() : null,
});

/**
 * Queues a notification for the order's customer inside the caller's transaction, so it is
 * stored if and only if the change it reports is committed (transactional outbox).
 */
export async function enqueueOrderNotification(
  client: PoolClient,
  orderId: number,
  kind: string,
  subject: string,
  body: string,
): Promise<number> {
  const { rows } = await client.query<{ id: number }>(
    `INSERT INTO notifications (user_id, order_id, kind, recipient, subject, body)
     SELECT o.user_id, o.id, $2, u.email, $3, $4
     FROM orders o JOIN users u ON u.id = o.user_id
     WHERE o.id = $1
     RETURNING id`,
    [orderId, kind, subject, body],
  );
  return rows[0].id;
}

/**
 * Sends pending notifications (all of them, or only `ids`). Each row is claimed with
 * SKIP LOCKED so parallel dispatchers never send the same message twice. A failure is
 * recorded and the message stays pending until MAX_NOTIFICATION_ATTEMPTS is reached.
 * Never throws: notification problems must not break the business operation.
 */
export async function dispatchNotifications(pool: Pool, notifier: Notifier, ids?: number[]): Promise<number> {
  let sent = 0;
  try {
    const { rows } = await pool.query<{ id: number }>(
      `SELECT id FROM notifications
       WHERE status = 'pending' AND ($1::bigint[] IS NULL OR id = ANY($1::bigint[]))
       ORDER BY id`,
      [ids ?? null],
    );
    for (const { id } of rows) {
      if (await dispatchOne(pool, notifier, id)) sent++;
    }
  } catch (err) {
    console.error('Notification dispatch failed', err);
  }
  return sent;
}

async function dispatchOne(pool: Pool, notifier: Notifier, id: number): Promise<boolean> {
  return withTransaction(pool, async (client) => {
    const { rows: [n] } = await client.query<NotificationRow>(
      `SELECT * FROM notifications WHERE id = $1 AND status = 'pending' FOR UPDATE SKIP LOCKED`,
      [id],
    );
    if (!n) return false; // already sent, or being sent by another dispatcher
    try {
      await notifier.send({
        to: n.recipient,
        subject: n.subject,
        body: n.body,
        kind: n.kind,
        idempotencyKey: `notification-${n.id}`,
      });
    } catch (err) {
      await client.query(
        `UPDATE notifications
         SET attempts = attempts + 1, last_error = $2,
             status = CASE WHEN attempts + 1 >= $3 THEN 'failed' ELSE 'pending' END
         WHERE id = $1`,
        [n.id, (err as Error).message, MAX_NOTIFICATION_ATTEMPTS],
      );
      return false;
    }
    await client.query(
      `UPDATE notifications SET status = 'sent', attempts = attempts + 1, sent_at = now(), last_error = NULL WHERE id = $1`,
      [n.id],
    );
    return true;
  });
}

export async function listNotifications(pool: Pool, userId: number): Promise<Notification[]> {
  const { rows } = await pool.query<NotificationRow>('SELECT * FROM notifications WHERE user_id = $1 ORDER BY id', [userId]);
  return rows.map(toNotification);
}

/** Periodically retries notifications that could not be sent right away. */
export function startNotificationRetries(pool: Pool, notifier: Notifier, intervalMs = 30_000): () => void {
  const timer = setInterval(() => {
    void dispatchNotifications(pool, notifier);
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
