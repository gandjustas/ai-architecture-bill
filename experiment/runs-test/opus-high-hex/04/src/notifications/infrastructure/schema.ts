import type { Migration } from '../../shared/infrastructure/migrations';

export const notificationsMigrations: Migration[] = [
  {
    id: 'notifications_001_init',
    sql: `
      CREATE TABLE notifications (
        id uuid PRIMARY KEY,
        recipient_id text NOT NULL,
        channel text NOT NULL CHECK (channel IN ('email')),
        address text NOT NULL,
        topic text NOT NULL,
        subject text NOT NULL,
        body text NOT NULL,
        status text NOT NULL CHECK (status IN ('pending', 'sent', 'failed')),
        provider_message_id text,
        error text,
        created_at timestamptz NOT NULL,
        sent_at timestamptz
      );
      CREATE INDEX notifications_recipient_idx ON notifications (recipient_id, created_at DESC);
    `,
  },
];
