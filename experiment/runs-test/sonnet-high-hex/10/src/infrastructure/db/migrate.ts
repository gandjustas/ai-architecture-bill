import { Pool } from 'pg';

/**
 * Each bounded context owns its tables. There are deliberately no foreign keys
 * between tables of different contexts: they reference each other by id only.
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id            UUID PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('customer', 'manager', 'support', 'admin')),
  created_at    TIMESTAMPTZ NOT NULL
);
-- manager and support roles were added later; keeps databases created before them working
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check
  CHECK (role IN ('customer', 'manager', 'support', 'admin'));

CREATE TABLE IF NOT EXISTS products (
  id            UUID PRIMARY KEY,
  name          TEXT NOT NULL,
  description   TEXT NOT NULL DEFAULT '',
  price_kopecks BIGINT NOT NULL CHECK (price_kopecks > 0),
  currency      TEXT NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR')),
  stock         INTEGER NOT NULL CHECK (stock >= 0),
  created_at    TIMESTAMPTZ NOT NULL,
  updated_at    TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS cart_items (
  user_id    UUID NOT NULL,
  product_id UUID NOT NULL,
  quantity   INTEGER NOT NULL CHECK (quantity > 0),
  position   INTEGER NOT NULL,
  PRIMARY KEY (user_id, product_id)
);

CREATE TABLE IF NOT EXISTS orders (
  id            UUID PRIMARY KEY,
  user_id       UUID NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('pending', 'paid', 'delivered', 'cancelled')),
  total_kopecks BIGINT NOT NULL CHECK (total_kopecks >= 0),
  subtotal_kopecks BIGINT,
  discount_kopecks BIGINT NOT NULL DEFAULT 0,
  discount_percent INTEGER NOT NULL DEFAULT 0,
  promo_code    TEXT,
  currency      TEXT NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR')),
  created_at    TIMESTAMPTZ NOT NULL,
  paid_at       TIMESTAMPTZ,
  delivered_at  TIMESTAMPTZ,
  cancelled_at  TIMESTAMPTZ,
  refund_id     UUID, -- legacy: one refund per order; superseded by refund_ids
  paid_kopecks  BIGINT NOT NULL DEFAULT 0,
  refund_ids    UUID[] NOT NULL DEFAULT '{}',
  assembly_started_at TIMESTAMPTZ,
  cancellation_reason TEXT
);
-- delivery and refunds were added later; keeps databases created before them working
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS refund_id UUID;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS assembly_started_at TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancellation_reason TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS subtotal_kopecks BIGINT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_kopecks BIGINT NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_percent INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS promo_code TEXT;
UPDATE orders SET subtotal_kopecks = total_kopecks WHERE subtotal_kopecks IS NULL;
-- payment in parts: how much of the total has been paid, and the refunds of a cancelled order
ALTER TABLE orders ADD COLUMN IF NOT EXISTS paid_kopecks BIGINT NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS refund_ids UUID[] NOT NULL DEFAULT '{}';
UPDATE orders SET paid_kopecks = total_kopecks WHERE paid_at IS NOT NULL AND paid_kopecks = 0;
UPDATE orders SET refund_ids = ARRAY[refund_id] WHERE refund_id IS NOT NULL AND cardinality(refund_ids) = 0;
-- refunds of part of an order: money returned so far, and the units given back per line
ALTER TABLE orders ADD COLUMN IF NOT EXISTS refunded_kopecks BIGINT NOT NULL DEFAULT 0;
UPDATE orders SET refunded_kopecks = paid_kopecks WHERE cardinality(refund_ids) > 0 AND refunded_kopecks = 0;
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
ALTER TABLE orders ADD CONSTRAINT orders_status_check
  CHECK (status IN ('pending', 'paid', 'delivered', 'cancelled'));
-- regions: users have one; an order carries the region of its delivery address (null = before regions existed)
ALTER TABLE users ADD COLUMN IF NOT EXISTS region TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_region TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_city TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_street TEXT;
CREATE INDEX IF NOT EXISTS orders_user_idx ON orders (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS orders_region_idx ON orders (delivery_region, created_at DESC);

CREATE TABLE IF NOT EXISTS order_items (
  order_id           UUID NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  product_id         UUID NOT NULL,
  product_name       TEXT NOT NULL,
  unit_price_kopecks BIGINT NOT NULL CHECK (unit_price_kopecks > 0),
  quantity           INTEGER NOT NULL CHECK (quantity > 0),
  position           INTEGER NOT NULL,
  PRIMARY KEY (order_id, product_id)
);

ALTER TABLE order_items ADD COLUMN IF NOT EXISTS returned_quantity INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS payments (
  id             UUID PRIMARY KEY,
  order_id       UUID NOT NULL,
  amount_kopecks BIGINT NOT NULL CHECK (amount_kopecks > 0),
  currency       TEXT NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR')),
  status         TEXT NOT NULL CHECK (status IN ('approved', 'declined')),
  card_last4     TEXT,
  decline_reason TEXT,
  created_at     TIMESTAMPTZ NOT NULL
);
-- second payment method (PayPal); keeps databases created before it existed working
ALTER TABLE payments ADD COLUMN IF NOT EXISTS method TEXT NOT NULL DEFAULT 'card'
  CHECK (method IN ('card', 'paypal'));
ALTER TABLE payments ADD COLUMN IF NOT EXISTS payer_email TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS external_reference TEXT;
ALTER TABLE payments ALTER COLUMN card_last4 DROP NOT NULL;
-- an order may be paid with several payments; this used to allow only one approved payment
DROP INDEX IF EXISTS payments_one_approved_per_order;
CREATE INDEX IF NOT EXISTS payments_order_idx ON payments (order_id);
-- the delivery region of the paid order, copied at payment time (it never changes)
ALTER TABLE payments ADD COLUMN IF NOT EXISTS region TEXT;

CREATE TABLE IF NOT EXISTS refunds (
  id                 UUID PRIMARY KEY,
  payment_id         UUID NOT NULL REFERENCES payments (id),
  order_id           UUID NOT NULL,
  amount_kopecks     BIGINT NOT NULL CHECK (amount_kopecks > 0),
  currency           TEXT NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR')),
  method             TEXT NOT NULL CHECK (method IN ('card', 'paypal')),
  status             TEXT NOT NULL CHECK (status IN ('succeeded', 'failed')),
  external_reference TEXT,
  failure_reason     TEXT,
  reason             TEXT,
  created_at         TIMESTAMPTZ NOT NULL
);
-- a payment can be refunded in several parts; this used to allow one successful refund per payment
DROP INDEX IF EXISTS refunds_one_succeeded_per_payment;
CREATE INDEX IF NOT EXISTS refunds_payment_idx ON refunds (payment_id);

-- multi-currency was added later; existing rows are in roubles
ALTER TABLE products ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB'
  CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE orders ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB'
  CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE payments ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB'
  CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS reason TEXT;
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB'
  CHECK (currency IN ('RUB', 'USD', 'EUR'));
`;

export async function migrate(pool: Pool): Promise<void> {
  const client = await pool.connect();
  try {
    // serialize concurrent migrations (e.g. several processes starting at once)
    await client.query('SELECT pg_advisory_lock(727001)');
    try {
      await client.query(SCHEMA);
    } finally {
      await client.query('SELECT pg_advisory_unlock(727001)');
    }
  } finally {
    client.release();
  }
}
