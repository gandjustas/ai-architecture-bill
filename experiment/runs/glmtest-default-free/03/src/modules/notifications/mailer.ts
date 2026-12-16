import type { PoolClient } from 'pg';

export type NotificationType = 'order_cancelled' | 'refund_failed';

export interface NotificationInput {
  userId: number;
  type: NotificationType;
  payload: Record<string, unknown>;
}

/**
 * Notification sender stub.
 *
 * A real integration would call an email/push provider here. The stub
 * "delivers" the message by writing it to the notifications log (so the
 * behaviour is observable and testable) and printing a line to the console.
 * Runs inside the caller's transaction, so a notification is stored if and
 * only if the surrounding business operation commits.
 */
export async function sendNotification(client: PoolClient, input: NotificationInput): Promise<void> {
  await client.query(
    'INSERT INTO notifications (user_id, type, payload) VALUES ($1, $2, $3::jsonb)',
    [input.userId, input.type, JSON.stringify(input.payload)],
  );
  console.log(`[mailer] -> user #${input.userId}: ${input.type} ${JSON.stringify(input.payload)}`);
}
