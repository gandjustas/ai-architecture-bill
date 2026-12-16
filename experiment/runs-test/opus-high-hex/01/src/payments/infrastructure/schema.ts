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
  {
    id: 'payments_002_payment_methods',
    sql: `
      ALTER TABLE payments
        ADD COLUMN method text NOT NULL DEFAULT 'card' CHECK (method IN ('card', 'paypal')),
        ADD COLUMN provider_reference text,
        ADD COLUMN approval_url text,
        ADD COLUMN updated_at timestamptz;
      UPDATE payments SET updated_at = created_at WHERE updated_at IS NULL;
      ALTER TABLE payments
        ALTER COLUMN method DROP DEFAULT,
        ALTER COLUMN updated_at SET NOT NULL,
        ALTER COLUMN card_last4 DROP NOT NULL,
        ALTER COLUMN card_brand DROP NOT NULL,
        DROP CONSTRAINT payments_status_check,
        ADD CONSTRAINT payments_status_check CHECK (status IN ('pending', 'succeeded', 'declined')),
        ADD CONSTRAINT payments_card_details_check CHECK (method <> 'card' OR (card_last4 IS NOT NULL AND card_brand IS NOT NULL)),
        ADD CONSTRAINT payments_provider_reference_check CHECK (method <> 'paypal' OR provider_reference IS NOT NULL);
    `,
  },
];
