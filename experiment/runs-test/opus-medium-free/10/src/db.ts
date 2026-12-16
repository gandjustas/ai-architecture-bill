import { Pool, PoolClient, types } from 'pg';

// BIGINT (int8) -> number. Money values in kopecks stay well below 2^53.
types.setTypeParser(20, (v) => Number(v));

export function createPool(connectionString = process.env.DATABASE_URL): Pool {
  if (!connectionString) {
    throw new Error('DATABASE_URL is not set');
  }
  return new Pool({ connectionString });
}

export async function withTransaction<T>(pool: Pool, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id            BIGSERIAL PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('customer', 'admin')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS products (
  id            BIGSERIAL PRIMARY KEY,
  name          TEXT NOT NULL,
  description   TEXT NOT NULL DEFAULT '',
  price_kopecks BIGINT NOT NULL CHECK (price_kopecks >= 0),
  stock         INTEGER NOT NULL CHECK (stock >= 0),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cart_items (
  user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id BIGINT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  quantity   INTEGER NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (user_id, product_id)
);

CREATE TABLE IF NOT EXISTS orders (
  id            BIGSERIAL PRIMARY KEY,
  user_id       BIGINT NOT NULL REFERENCES users(id),
  status        TEXT NOT NULL CHECK (status IN ('pending', 'paid', 'cancelled')),
  total_kopecks BIGINT NOT NULL CHECK (total_kopecks >= 0),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  paid_at       TIMESTAMPTZ,
  cancelled_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS orders_user_id_idx ON orders(user_id);

CREATE TABLE IF NOT EXISTS order_items (
  order_id      BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id    BIGINT NOT NULL REFERENCES products(id),
  product_name  TEXT NOT NULL,
  price_kopecks BIGINT NOT NULL CHECK (price_kopecks >= 0),
  quantity      INTEGER NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (order_id, product_id)
);

CREATE TABLE IF NOT EXISTS payments (
  id             BIGSERIAL PRIMARY KEY,
  order_id       BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  amount_kopecks BIGINT NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('succeeded', 'declined')),
  transaction_id TEXT,
  card_last4     TEXT NOT NULL,
  error          TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- (v1 had a unique "one successful payment per order" index; removed in v8 for partial payments.)

-- v2: multiple payment methods (card, PayPal)
ALTER TABLE payments ADD COLUMN IF NOT EXISTS method TEXT NOT NULL DEFAULT 'card';
ALTER TABLE payments ADD COLUMN IF NOT EXISTS provider_ref TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE payments ALTER COLUMN card_last4 DROP NOT NULL;
-- (The status check is (re)defined in v3 with the full status list: re-adding a narrower
--  check here would fail on re-run once refunded payments exist.)
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_method_check;
ALTER TABLE payments ADD CONSTRAINT payments_method_check CHECK (method IN ('card', 'paypal'));
CREATE UNIQUE INDEX IF NOT EXISTS payments_provider_ref_uniq
  ON payments(method, provider_ref) WHERE provider_ref IS NOT NULL;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS redirect_url TEXT;
-- Globally unique key for idempotent calls to the payment provider.
ALTER TABLE payments ADD COLUMN IF NOT EXISTS idempotency_key UUID NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_method TEXT;

-- v3: delivery status, cancellation of paid orders with refunds
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS refunded_at TIMESTAMPTZ;
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
ALTER TABLE orders ADD CONSTRAINT orders_status_check
  CHECK (status IN ('pending', 'paid', 'delivered', 'cancelled'));
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_status_check;
ALTER TABLE payments ADD CONSTRAINT payments_status_check
  CHECK (status IN ('pending', 'succeeded', 'declined', 'cancelled', 'refunded'));

CREATE TABLE IF NOT EXISTS refunds (
  id              BIGSERIAL PRIMARY KEY,
  payment_id      BIGINT NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
  order_id        BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  method          TEXT NOT NULL CHECK (method IN ('card', 'paypal')),
  amount_kopecks  BIGINT NOT NULL CHECK (amount_kopecks > 0),
  status          TEXT NOT NULL CHECK (status IN ('succeeded', 'failed')),
  provider_ref    TEXT,
  error           TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- (v3 had a unique "one successful refund per payment" index; removed in v10 for partial refunds.)

-- v4: multi-currency. Amounts stay in minor units (kopecks / cents); existing rows are RUB.
ALTER TABLE products ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB';
ALTER TABLE orders   ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB';
ALTER TABLE payments ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB';
ALTER TABLE refunds  ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB';
ALTER TABLE products DROP CONSTRAINT IF EXISTS products_currency_check;
ALTER TABLE products ADD CONSTRAINT products_currency_check CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_currency_check;
ALTER TABLE orders ADD CONSTRAINT orders_currency_check CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_currency_check;
ALTER TABLE payments ADD CONSTRAINT payments_currency_check CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE refunds DROP CONSTRAINT IF EXISTS refunds_currency_check;
ALTER TABLE refunds ADD CONSTRAINT refunds_currency_check CHECK (currency IN ('RUB', 'USD', 'EUR'));

-- v5: staff roles
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('customer', 'manager', 'support', 'admin'));

-- v6: assembly stage, cancellation reason
ALTER TABLE orders ADD COLUMN IF NOT EXISTS assembly_started_at TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancel_reason TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancelled_by BIGINT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS reason TEXT;

-- v7: discounts. total_kopecks is the amount to pay (after discount).
ALTER TABLE orders ADD COLUMN IF NOT EXISTS subtotal_kopecks BIGINT;
UPDATE orders SET subtotal_kopecks = total_kopecks WHERE subtotal_kopecks IS NULL;
ALTER TABLE orders ALTER COLUMN subtotal_kopecks SET NOT NULL;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_kopecks BIGINT NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_type TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_percent INTEGER;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS promo_code TEXT;
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_discount_check;
ALTER TABLE orders ADD CONSTRAINT orders_discount_check CHECK (
  discount_kopecks >= 0
  AND discount_kopecks * 2 <= subtotal_kopecks
  AND total_kopecks = subtotal_kopecks - discount_kopecks
  AND (discount_type IS NULL OR discount_type IN ('volume', 'promo'))
);

-- v8: partial payments — an order may have several successful payments.
DROP INDEX IF EXISTS payments_one_success_per_order;
CREATE INDEX IF NOT EXISTS payments_order_status_idx ON payments(order_id, status);
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_amount_positive;
ALTER TABLE payments ADD CONSTRAINT payments_amount_positive CHECK (amount_kopecks > 0);

-- v9: regions. Staff see/act only on orders of their region; legacy orders have no region.
ALTER TABLE users  ADD COLUMN IF NOT EXISTS region TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS shipping_address JSONB;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS shipping_region TEXT;
CREATE INDEX IF NOT EXISTS orders_shipping_region_idx ON orders(shipping_region);

-- v10: partial refunds ("returns") of some order items without cancelling the order.
-- A payment may now have several successful refunds (one per return, plus the final one on cancel).
DROP INDEX IF EXISTS refunds_one_success_per_payment;
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS returned_quantity INTEGER NOT NULL DEFAULT 0;
ALTER TABLE order_items DROP CONSTRAINT IF EXISTS order_items_returned_quantity_check;
ALTER TABLE order_items ADD CONSTRAINT order_items_returned_quantity_check
  CHECK (returned_quantity >= 0 AND returned_quantity <= quantity);
CREATE TABLE IF NOT EXISTS order_returns (
  id             BIGSERIAL PRIMARY KEY,
  order_id       BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  -- [{productId, name, quantity, amountKopecks}]
  items          JSONB NOT NULL,
  amount_kopecks BIGINT NOT NULL CHECK (amount_kopecks >= 0),
  currency       TEXT NOT NULL CHECK (currency IN ('RUB', 'USD', 'EUR')),
  reason         TEXT NOT NULL,
  -- completed: the whole amount went back to the buyer; failed: a provider refused, retry refunds the rest.
  status         TEXT NOT NULL CHECK (status IN ('completed', 'failed')),
  created_by     BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS order_returns_order_idx ON order_returns(order_id);
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS return_id BIGINT REFERENCES order_returns(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS refunds_payment_idx ON refunds(payment_id, status);
`;

export async function migrate(pool: Pool): Promise<void> {
  // Serialize concurrent migrations (e.g. parallel test workers).
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock(727001)');
    await client.query(SCHEMA);
  } finally {
    await client.query('SELECT pg_advisory_unlock(727001)').catch(() => undefined);
    client.release();
  }
}
