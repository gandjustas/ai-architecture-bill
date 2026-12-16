import type { Database } from '../../shared/infrastructure/Database';
import { Notification, type NotificationStatus } from '../domain/Notification';
import type { NotificationRepository } from '../domain/NotificationRepository';

interface NotificationRow {
  id: string;
  recipient_id: string;
  channel: 'email';
  address: string;
  topic: string;
  subject: string;
  body: string;
  status: NotificationStatus;
  provider_message_id: string | null;
  error: string | null;
  created_at: Date;
  sent_at: Date | null;
}

export class PgNotificationRepository implements NotificationRepository {
  constructor(private readonly db: Database) {}

  async save(n: Notification): Promise<void> {
    await this.db.query(
      `INSERT INTO notifications (id, recipient_id, channel, address, topic, subject, body, status, provider_message_id, error, created_at, sent_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       ON CONFLICT (id) DO UPDATE SET
         status = EXCLUDED.status,
         provider_message_id = EXCLUDED.provider_message_id,
         error = EXCLUDED.error,
         sent_at = EXCLUDED.sent_at`,
      [n.id, n.recipientId, n.channel, n.address, n.topic, n.subject, n.body, n.status, n.providerMessageId, n.error, n.createdAt, n.sentAt],
    );
  }

  async listByRecipient(recipientId: string): Promise<Notification[]> {
    const rows = await this.db.query<NotificationRow>(
      'SELECT * FROM notifications WHERE recipient_id = $1 ORDER BY created_at DESC, id',
      [recipientId],
    );
    return rows.map((r) =>
      Notification.restore({
        id: r.id,
        recipientId: r.recipient_id,
        channel: r.channel,
        address: r.address,
        topic: r.topic,
        subject: r.subject,
        body: r.body,
        status: r.status,
        providerMessageId: r.provider_message_id,
        error: r.error,
        createdAt: r.created_at,
        sentAt: r.sent_at,
      }),
    );
  }
}
