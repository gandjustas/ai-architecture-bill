import { query, withTransaction } from "./db";

const DDL = `
CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  name          TEXT,
  role          TEXT NOT NULL DEFAULT 'buyer'
                CHECK (role IN ('buyer', 'admin', 'manager', 'support')),
  region        TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check
  CHECK (role IN ('buyer', 'admin', 'manager', 'support'));
ALTER TABLE users ADD COLUMN IF NOT EXISTS region TEXT;

CREATE TABLE IF NOT EXISTS products (
  id          SERIAL PRIMARY KEY,
  name        TEXT NOT NULL,
  price_cents BIGINT NOT NULL CHECK (price_cents >= 0),
  currency    TEXT NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR')),
  stock       INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE products ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB'
  CHECK (currency IN ('RUB', 'USD', 'EUR'));

CREATE TABLE IF NOT EXISTS cart_items (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  quantity   INTEGER NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (user_id, product_id)
);

CREATE TABLE IF NOT EXISTS orders (
  id          SERIAL PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id),
  status      TEXT NOT NULL DEFAULT 'awaiting_payment'
              CHECK (status IN ('awaiting_payment', 'paid', 'delivered', 'cancelled')),
  total_cents BIGINT NOT NULL CHECK (total_cents >= 0),
  currency    TEXT NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR')),
  assembly_started BOOLEAN NOT NULL DEFAULT false,
  promo_code  TEXT,
  discount_cents BIGINT NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
  delivery_region TEXT,
  shipping_address JSONB,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE orders ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB'
  CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE orders ADD COLUMN IF NOT EXISTS assembly_started BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS promo_code TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_cents BIGINT NOT NULL DEFAULT 0
  CHECK (discount_cents >= 0);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_region TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS shipping_address JSONB;

CREATE TABLE IF NOT EXISTS order_items (
  order_id    INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id  INTEGER NOT NULL REFERENCES products(id),
  product_name TEXT NOT NULL,
  price_cents BIGINT NOT NULL CHECK (price_cents >= 0),
  quantity    INTEGER NOT NULL CHECK (quantity > 0),
  refunded_quantity INTEGER NOT NULL DEFAULT 0 CHECK (refunded_quantity >= 0),
  PRIMARY KEY (order_id, product_id)
);

ALTER TABLE order_items ADD COLUMN IF NOT EXISTS refunded_quantity INTEGER NOT NULL DEFAULT 0
  CHECK (refunded_quantity >= 0 AND refunded_quantity <= quantity);

CREATE TABLE IF NOT EXISTS payments (
  id          SERIAL PRIMARY KEY,
  order_id    INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  amount_cents BIGINT NOT NULL CHECK (amount_cents >= 0),
  method      TEXT NOT NULL DEFAULT 'card' CHECK (method IN ('card', 'paypal')),
  currency    TEXT NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR')),
  status      TEXT NOT NULL CHECK (status IN ('success', 'declined')),
  gateway_ref TEXT,
  refunded_cents BIGINT NOT NULL DEFAULT 0 CHECK (refunded_cents >= 0),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- заказ может оплачиваться несколькими платежами, поэтому order_id без UNIQUE
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_order_id_key;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS method TEXT NOT NULL DEFAULT 'card'
  CHECK (method IN ('card', 'paypal'));
ALTER TABLE payments ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB'
  CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE payments ADD COLUMN IF NOT EXISTS refunded_cents BIGINT NOT NULL DEFAULT 0
  CHECK (refunded_cents >= 0 AND refunded_cents <= amount_cents);

ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
ALTER TABLE orders ADD CONSTRAINT orders_status_check
  CHECK (status IN ('awaiting_payment', 'paid', 'delivered', 'cancelled'));

CREATE TABLE IF NOT EXISTS refunds (
  id          SERIAL PRIMARY KEY,
  order_id    INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  amount_cents BIGINT NOT NULL CHECK (amount_cents >= 0),
  method      TEXT CHECK (method IN ('card', 'paypal')),
  currency    TEXT NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR')),
  status      TEXT NOT NULL DEFAULT 'refunded' CHECK (status IN ('refunded', 'failed')),
  gateway_ref TEXT,
  reason      TEXT,
  kind        TEXT NOT NULL DEFAULT 'cancellation' CHECK (kind IN ('cancellation', 'items')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE refunds ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB'
  CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS reason TEXT;
ALTER TABLE refunds ALTER COLUMN method DROP NOT NULL;
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'cancellation'
  CHECK (kind IN ('cancellation', 'items'));

-- распределение возврата по успешным платежам заказа
CREATE TABLE IF NOT EXISTS refund_portions (
  id          SERIAL PRIMARY KEY,
  refund_id   INTEGER NOT NULL REFERENCES refunds(id) ON DELETE CASCADE,
  payment_id  INTEGER NOT NULL REFERENCES payments(id),
  amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
  gateway_ref TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS notifications (
  id         SERIAL PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  order_id   INTEGER REFERENCES orders(id) ON DELETE CASCADE,
  type       TEXT NOT NULL,
  message    TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
`;

export async function migrate(): Promise<void> {
  await withTransaction(async (client) => {
    await client.query(DDL);
  });
}

export async function truncateAll(): Promise<void> {
  await query(
    "TRUNCATE payments, order_items, orders, cart_items, products, users RESTART IDENTITY CASCADE"
  );
}