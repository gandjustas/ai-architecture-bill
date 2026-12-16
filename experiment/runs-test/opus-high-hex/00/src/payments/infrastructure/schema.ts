import type { Migration } from '../../shared/infrastructure/migrations';

export const paymentsMigrations: Migration[] = [
  {
    id: 'payments_001_init',
    sql: `
      CREATE TABLE payments (
        id uuid PRIMARY KEY,
        order_id text NOT NULL,
        payer_id text NOT NULL,
        amount_kopecks bigint NOT NULL CHECK (amount_kopecks >= 0),
        status text NOT NULL CHECK (status IN ('succeeded', 'declined')),
        card_last4 text NOT NULL,
        card_brand text NOT NULL,
        gateway_transaction_id text,
        failure_reason text,
        created_at timestamptz NOT NULL
      );
      CREATE INDEX payments_order_idx ON payments (order_id);
      -- Защита от двойной оплаты на уровне хранилища.
      CREATE UNIQUE INDEX payments_one_success_per_order ON payments (order_id) WHERE status = 'succeeded';
    `,
  },
];
