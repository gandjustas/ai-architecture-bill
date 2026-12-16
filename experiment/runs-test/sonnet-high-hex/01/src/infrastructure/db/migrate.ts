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
  role          TEXT NOT NULL CHECK (role IN ('customer', 'admin')),
  created_at    TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS products (
  id            UUID PRIMARY KEY,
  name          TEXT NOT NULL,
  description   TEXT NOT NULL DEFAULT '',
  price_kopecks BIGINT NOT NULL CHECK (price_kopecks > 0),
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
  status        TEXT NOT NULL CHECK (status IN ('pending', 'paid', 'cancelled')),
  total_kopecks BIGINT NOT NULL CHECK (total_kopecks >= 0),
  created_at    TIMESTAMPTZ NOT NULL,
  paid_at       TIMESTAMPTZ,
  cancelled_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS orders_user_idx ON orders (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS order_items (
  order_id           UUID NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  product_id         UUID NOT NULL,
  product_name       TEXT NOT NULL,
  unit_price_kopecks BIGINT NOT NULL CHECK (unit_price_kopecks > 0),
  quantity           INTEGER NOT NULL CHECK (quantity > 0),
  position           INTEGER NOT NULL,
  PRIMARY KEY (order_id, product_id)
);

CREATE TABLE IF NOT EXISTS payments (
  id             UUID PRIMARY KEY,
  order_id       UUID NOT NULL,
  amount_kopecks BIGINT NOT NULL CHECK (amount_kopecks > 0),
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
CREATE UNIQUE INDEX IF NOT EXISTS payments_one_approved_per_order
  ON payments (order_id) WHERE status = 'approved';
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
