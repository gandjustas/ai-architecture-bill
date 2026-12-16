import { Pool } from 'pg';

/**
 * Idempotent schema bootstrap + in-place upgrades. Each bounded context owns
 * its own PostgreSQL schema; there are no foreign keys ACROSS contexts
 * (integration happens at the application level), only within one context
 * (orders.orders <-> orders.order_items, payments.payments <-> payments.refunds).
 */

/** Idempotent column rename, used to upgrade older installations. */
function renameColumn(schema: string, table: string, from: string, to: string): string {
  return `
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = '${schema}' AND table_name = '${table}' AND column_name = '${from}'
  ) AND NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = '${schema}' AND table_name = '${table}' AND column_name = '${to}'
  ) THEN
    EXECUTE 'ALTER TABLE ${schema}.${table} RENAME COLUMN ${from} TO ${to}';
  END IF;
END $$;
`;
}

const SCHEMA_SQL = `
CREATE SCHEMA IF NOT EXISTS users;
CREATE SCHEMA IF NOT EXISTS catalog;
CREATE SCHEMA IF NOT EXISTS orders;
CREATE SCHEMA IF NOT EXISTS payments;

CREATE TABLE IF NOT EXISTS users.users (
  id            UUID PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('customer', 'manager', 'support', 'admin')),
  region        TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS catalog.products (
  id            UUID PRIMARY KEY,
  title         TEXT NOT NULL,
  description   TEXT NOT NULL DEFAULT '',
  price_minor   BIGINT NOT NULL CHECK (price_minor >= 0),
  currency      TEXT NOT NULL CHECK (currency IN ('RUB', 'USD', 'EUR')),
  stock         INTEGER NOT NULL CHECK (stock >= 0),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS orders.cart_items (
  user_id    UUID NOT NULL,
  product_id UUID NOT NULL,
  quantity   INTEGER NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (user_id, product_id)
);

CREATE TABLE IF NOT EXISTS orders.orders (
  id            UUID PRIMARY KEY,
  user_id       UUID NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('pending_payment', 'paid', 'delivered', 'canceled')),
  currency      TEXT NOT NULL CHECK (currency IN ('RUB', 'USD', 'EUR')),
  delivery_region TEXT NOT NULL,
  delivery_address TEXT NOT NULL,
  total_minor   BIGINT NOT NULL CHECK (total_minor >= 0),
  discount_minor BIGINT NOT NULL DEFAULT 0,
  refunded_minor BIGINT NOT NULL DEFAULT 0,
  promo_code    TEXT,
  packing_started BOOLEAN NOT NULL DEFAULT false,
  cancel_reason TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS orders_orders_user_idx ON orders.orders (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS orders_orders_region_idx ON orders.orders (delivery_region, created_at DESC);

CREATE TABLE IF NOT EXISTS orders.order_items (
  order_id         UUID NOT NULL REFERENCES orders.orders (id) ON DELETE CASCADE,
  position         INTEGER NOT NULL,
  product_id       UUID NOT NULL,
  title            TEXT NOT NULL,
  unit_price_minor BIGINT NOT NULL CHECK (unit_price_minor >= 0),
  quantity         INTEGER NOT NULL CHECK (quantity > 0),
  refunded_quantity INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (order_id, position)
);

CREATE TABLE IF NOT EXISTS payments.payments (
  id                     UUID PRIMARY KEY,
  order_id               UUID NOT NULL,
  user_id                UUID NOT NULL,
  region                 TEXT NOT NULL,
  method                 TEXT NOT NULL DEFAULT 'card' CHECK (method IN ('card', 'paypal')),
  currency               TEXT NOT NULL CHECK (currency IN ('RUB', 'USD', 'EUR')),
  amount_minor           BIGINT NOT NULL CHECK (amount_minor >= 0),
  status                 TEXT NOT NULL CHECK (status IN ('pending', 'succeeded', 'failed')),
  card_last4             TEXT,
  gateway_transaction_id TEXT,
  gateway_reference      TEXT,
  failure_reason         TEXT,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS payments_payments_order_idx ON payments.payments (order_id);
CREATE INDEX IF NOT EXISTS payments_payments_user_idx ON payments.payments (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS payments_payments_region_idx ON payments.payments (region, created_at DESC);

CREATE TABLE IF NOT EXISTS payments.refunds (
  id                     UUID PRIMARY KEY,
  payment_id             UUID NOT NULL,
  order_id               UUID NOT NULL,
  user_id                UUID NOT NULL,
  method                 TEXT NOT NULL CHECK (method IN ('card', 'paypal')),
  currency               TEXT NOT NULL CHECK (currency IN ('RUB', 'USD', 'EUR')),
  amount_minor           BIGINT NOT NULL CHECK (amount_minor >= 0),
  reason                 TEXT NOT NULL DEFAULT '',
  status                 TEXT NOT NULL CHECK (status IN ('pending', 'succeeded', 'failed')),
  gateway_transaction_id TEXT,
  failure_reason         TEXT,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS payments_refunds_order_idx ON payments.refunds (order_id);
CREATE INDEX IF NOT EXISTS payments_refunds_payment_idx ON payments.refunds (payment_id);

-- Upgrades for installations created before multi-currency support:
-- amounts were renamed from *_kopecks to *_minor (kopecks for RUB, cents for
-- USD/EUR), and every monetary table got a currency column.
${renameColumn('catalog', 'products', 'price_kopecks', 'price_minor')}
${renameColumn('orders', 'orders', 'total_kopecks', 'total_minor')}
${renameColumn('orders', 'order_items', 'unit_price_kopecks', 'unit_price_minor')}
${renameColumn('payments', 'payments', 'amount_kopecks', 'amount_minor')}
${renameColumn('payments', 'refunds', 'amount_kopecks', 'amount_minor')}

ALTER TABLE catalog.products ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB';
ALTER TABLE orders.orders ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB';
ALTER TABLE payments.payments ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB';
ALTER TABLE payments.refunds ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB';

ALTER TABLE payments.refunds ADD COLUMN IF NOT EXISTS reason TEXT NOT NULL DEFAULT '';

-- Upgrades for installations created before partial item refunds.
-- Refunds became partial: one payment can have several refund records,
-- so the UNIQUE constraint on payments.refunds.payment_id is dropped.
ALTER TABLE orders.orders ADD COLUMN IF NOT EXISTS refunded_minor BIGINT NOT NULL DEFAULT 0;
ALTER TABLE orders.order_items ADD COLUMN IF NOT EXISTS refunded_quantity INTEGER NOT NULL DEFAULT 0;
DO $$
DECLARE
  existing_constraint TEXT;
BEGIN
  FOR existing_constraint IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'payments.refunds'::regclass AND contype = 'u'
  LOOP
    EXECUTE format('ALTER TABLE payments.refunds DROP CONSTRAINT %I', existing_constraint);
  END LOOP;
END $$;
CREATE INDEX IF NOT EXISTS payments_refunds_payment_idx ON payments.refunds (payment_id);

-- Upgrades for installations created before regions.
ALTER TABLE users.users ADD COLUMN IF NOT EXISTS region TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE orders.orders ADD COLUMN IF NOT EXISTS delivery_region TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE orders.orders ADD COLUMN IF NOT EXISTS delivery_address TEXT;
ALTER TABLE payments.payments ADD COLUMN IF NOT EXISTS region TEXT NOT NULL DEFAULT 'unknown';
CREATE INDEX IF NOT EXISTS orders_orders_region_idx ON orders.orders (delivery_region, created_at DESC);
CREATE INDEX IF NOT EXISTS payments_payments_region_idx ON payments.payments (region, created_at DESC);

-- Upgrades for installations created before checkout discounts.
ALTER TABLE orders.orders ADD COLUMN IF NOT EXISTS discount_minor BIGINT NOT NULL DEFAULT 0;
ALTER TABLE orders.orders ADD COLUMN IF NOT EXISTS promo_code TEXT;

-- Upgrades for installations created before the packing stage and cancellation reasons.
ALTER TABLE orders.orders ADD COLUMN IF NOT EXISTS packing_started BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE orders.orders ADD COLUMN IF NOT EXISTS cancel_reason TEXT;

-- Upgrade for installations created before the manager/support roles:
-- recreate the users role check constraint.
DO $$
DECLARE
  existing_constraint TEXT;
BEGIN
  FOR existing_constraint IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'users.users'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%role%'
  LOOP
    EXECUTE format('ALTER TABLE users.users DROP CONSTRAINT %I', existing_constraint);
  END LOOP;
END $$;

ALTER TABLE users.users
  ADD CONSTRAINT users_role_check CHECK (role IN ('customer', 'manager', 'support', 'admin'));

-- Upgrades for installations created before the "delivered" order status:
-- recreate the orders status check constraint.
DO $$
DECLARE
  existing_constraint TEXT;
BEGIN
  FOR existing_constraint IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'orders.orders'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE orders.orders DROP CONSTRAINT %I', existing_constraint);
  END LOOP;
END $$;

ALTER TABLE orders.orders
  ADD CONSTRAINT orders_status_check CHECK (status IN ('pending_payment', 'paid', 'delivered', 'canceled'));

-- Recreate the payments status check constraint ('pending' was added with PayPal).
DO $$
DECLARE
  existing_constraint TEXT;
BEGIN
  FOR existing_constraint IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'payments.payments'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE payments.payments DROP CONSTRAINT %I', existing_constraint);
  END LOOP;
END $$;

ALTER TABLE payments.payments
  ADD CONSTRAINT payments_status_check CHECK (status IN ('pending', 'succeeded', 'failed'));
`;

export async function ensureSchema(pool: Pool): Promise<void> {
  await pool.query(SCHEMA_SQL);
}
