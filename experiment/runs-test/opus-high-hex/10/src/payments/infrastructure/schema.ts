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
  {
    id: 'payments_003_refunds',
    sql: `
      ALTER TABLE payments
        ADD COLUMN refunded_at timestamptz,
        DROP CONSTRAINT payments_status_check,
        ADD CONSTRAINT payments_status_check CHECK (status IN ('pending', 'succeeded', 'declined', 'refunded'));

      CREATE TABLE refunds (
        id uuid PRIMARY KEY,
        payment_id uuid NOT NULL REFERENCES payments (id),
        order_id text NOT NULL,
        method text NOT NULL CHECK (method IN ('card', 'paypal')),
        amount_kopecks bigint NOT NULL CHECK (amount_kopecks >= 0),
        provider_refund_id text NOT NULL,
        reason text NOT NULL,
        created_at timestamptz NOT NULL
      );
      -- Поддерживаются только полные возвраты: не больше одного на платёж.
      CREATE UNIQUE INDEX refunds_one_per_payment ON refunds (payment_id);
    `,
  },
  {
    id: 'payments_004_currency',
    sql: `
      -- Платежи и возвраты до появления валют были в рублях.
      ALTER TABLE payments ADD COLUMN currency text NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR'));
      ALTER TABLE payments ALTER COLUMN currency DROP DEFAULT;
      ALTER TABLE refunds ADD COLUMN currency text NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR'));
      ALTER TABLE refunds ALTER COLUMN currency DROP DEFAULT;
    `,
  },
  {
    id: 'payments_005_partial_payments',
    sql: `
      -- Заказ оплачивается частями: успешных платежей по заказу может быть несколько.
      -- От переплаты защищают блокировка заказа, агрегат Order и CHECK orders_no_overpayment.
      DROP INDEX payments_one_success_per_order;
    `,
  },
  {
    id: 'payments_006_order_region',
    sql: `
      -- Регион заказа (регион доставки), к которому относится платёж: по нему поддержка и администратор
      -- видят платежи своего региона. Регион заказа не меняется, поэтому хранится копией. У прежних
      -- платежей его нет — у их заказов не было адреса доставки.
      ALTER TABLE payments ADD COLUMN order_region text CHECK (order_region ~ '^[A-Z]{2}-[A-Z0-9]{1,3}$');
      CREATE INDEX payments_region_idx ON payments (order_region, created_at DESC);
    `,
  },
  {
    id: 'payments_007_partial_refunds',
    sql: `
      -- Возвратов по платежу может быть несколько (возврат части позиций заказа), в сумме не больше платежа.
      DROP INDEX refunds_one_per_payment;
      CREATE INDEX refunds_payment_idx ON refunds (payment_id);
      ALTER TABLE refunds ADD CONSTRAINT refunds_amount_positive CHECK (amount_kopecks > 0);
      ALTER TABLE payments ADD COLUMN refunded_kopecks bigint NOT NULL DEFAULT 0;
      UPDATE payments SET refunded_kopecks = amount_kopecks WHERE status = 'refunded';
      ALTER TABLE payments ADD CONSTRAINT payments_refund_within_amount
        CHECK (refunded_kopecks >= 0 AND refunded_kopecks <= amount_kopecks);
    `,
  },
];
