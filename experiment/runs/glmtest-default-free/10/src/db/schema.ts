/**
 * Database schema. Applied idempotently by `runMigrations()`, so it is safe
 * to execute on every service start.
 */
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'customer'
                CONSTRAINT users_role_chk CHECK (role IN ('customer', 'manager', 'support', 'admin')),
  region        TEXT NOT NULL DEFAULT 'moscow',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS products (
  id         SERIAL PRIMARY KEY,
  name       TEXT NOT NULL,
  price      INTEGER NOT NULL CHECK (price >= 0),
  currency   TEXT NOT NULL DEFAULT 'RUB' CONSTRAINT products_currency_chk CHECK (currency IN ('RUB', 'USD', 'EUR')),
  stock      INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS carts (
  id         SERIAL PRIMARY KEY,
  user_id    INTEGER NOT NULL UNIQUE REFERENCES users (id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cart_items (
  id         SERIAL PRIMARY KEY,
  cart_id    INTEGER NOT NULL REFERENCES carts (id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products (id),
  quantity   INTEGER NOT NULL CHECK (quantity > 0),
  UNIQUE (cart_id, product_id)
);

CREATE TABLE IF NOT EXISTS orders (
  id                 SERIAL PRIMARY KEY,
  user_id            INTEGER NOT NULL REFERENCES users (id),
  status             TEXT NOT NULL DEFAULT 'pending_payment'
                     CHECK (status IN ('pending_payment', 'paid', 'delivered', 'cancelled')),
  currency           TEXT NOT NULL DEFAULT 'RUB' CONSTRAINT orders_currency_chk CHECK (currency IN ('RUB', 'USD', 'EUR')),
  total              INTEGER NOT NULL CHECK (total >= 0),
  promo_code         TEXT,
  delivery_region    TEXT NOT NULL DEFAULT 'moscow',
  delivery_address   JSONB,
  picking_started_at TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS order_items (
  id           SERIAL PRIMARY KEY,
  order_id     INTEGER NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  product_id   INTEGER NOT NULL REFERENCES products (id),
  product_name TEXT NOT NULL,
  unit_price   INTEGER NOT NULL CHECK (unit_price >= 0),
  quantity     INTEGER NOT NULL CHECK (quantity > 0)
);

CREATE TABLE IF NOT EXISTS refunds (
  id             SERIAL PRIMARY KEY,
  order_id       INTEGER NOT NULL REFERENCES orders (id),
  payment_id     INTEGER NOT NULL REFERENCES payments (id),
  provider       TEXT NOT NULL CHECK (provider IN ('card', 'paypal')),
  status         TEXT NOT NULL CHECK (status IN ('succeeded', 'declined')),
  amount         INTEGER NOT NULL CHECK (amount >= 0),
  currency       TEXT NOT NULL DEFAULT 'RUB' CONSTRAINT refunds_currency_chk CHECK (currency IN ('RUB', 'USD', 'EUR')),
  reason         TEXT,
  refund_id      TEXT,
  failure_reason TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS refund_items (
  id            SERIAL PRIMARY KEY,
  refund_id     INTEGER NOT NULL REFERENCES refunds (id) ON DELETE CASCADE,
  order_item_id INTEGER NOT NULL REFERENCES order_items (id),
  quantity      INTEGER NOT NULL CHECK (quantity > 0)
);

CREATE TABLE IF NOT EXISTS notifications (
  id         SERIAL PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users (id),
  type       TEXT NOT NULL,
  payload    JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS payments (
  id             SERIAL PRIMARY KEY,
  order_id       INTEGER NOT NULL REFERENCES orders (id),
  method         TEXT NOT NULL DEFAULT 'card' CHECK (method IN ('card', 'paypal')),
  status         TEXT NOT NULL CHECK (status IN ('created', 'succeeded', 'declined')),
  amount         INTEGER NOT NULL CHECK (amount >= 0),
  card_last4     TEXT,
  account_email  TEXT,
  approval_token TEXT,
  transaction_id TEXT,
  failure_reason TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS orders_user_id_idx ON orders (user_id);
CREATE INDEX IF NOT EXISTS order_items_order_id_idx ON order_items (order_id);
CREATE INDEX IF NOT EXISTS payments_order_id_idx ON payments (order_id);
CREATE INDEX IF NOT EXISTS cart_items_cart_id_idx ON cart_items (cart_id);
CREATE INDEX IF NOT EXISTS refunds_order_id_idx ON refunds (order_id);
CREATE INDEX IF NOT EXISTS refund_items_refund_id_idx ON refund_items (refund_id);
CREATE INDEX IF NOT EXISTS refund_items_item_idx ON refund_items (order_item_id);
CREATE INDEX IF NOT EXISTS notifications_user_id_idx ON notifications (user_id);

-- Idempotent upgrades for databases created by an older version of the schema.
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_chk;
ALTER TABLE orders ADD CONSTRAINT orders_status_chk
  CHECK (status IN ('pending_payment', 'paid', 'delivered', 'cancelled'));
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_status_check;
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_status_chk;
ALTER TABLE payments ADD CONSTRAINT payments_status_chk
  CHECK (status IN ('created', 'succeeded', 'declined'));
ALTER TABLE payments ADD COLUMN IF NOT EXISTS method TEXT NOT NULL DEFAULT 'card'
  CHECK (method IN ('card', 'paypal'));
ALTER TABLE payments ADD COLUMN IF NOT EXISTS account_email TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS approval_token TEXT;
ALTER TABLE payments ALTER COLUMN card_last4 DROP NOT NULL;
ALTER TABLE products ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB';
ALTER TABLE payments ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB';
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB';
ALTER TABLE products DROP CONSTRAINT IF EXISTS products_currency_chk;
ALTER TABLE products ADD CONSTRAINT products_currency_chk CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_currency_chk;
ALTER TABLE orders ADD CONSTRAINT orders_currency_chk CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_currency_chk;
ALTER TABLE payments ADD CONSTRAINT payments_currency_chk CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE refunds DROP CONSTRAINT IF EXISTS refunds_currency_chk;
ALTER TABLE refunds ADD CONSTRAINT refunds_currency_chk CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_chk;
ALTER TABLE users ADD CONSTRAINT users_role_chk
  CHECK (role IN ('customer', 'manager', 'support', 'admin'));
ALTER TABLE orders ADD COLUMN IF NOT EXISTS picking_started_at TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS promo_code TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS region TEXT NOT NULL DEFAULT 'moscow';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_region TEXT NOT NULL DEFAULT 'moscow';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_address JSONB;
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS reason TEXT;
`;
