-- Orders service schema
-- Prices are stored in minor units (kopecks for RUB, cents for USD/EUR) to avoid float rounding.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  role          text NOT NULL CHECK (role IN ('customer', 'manager', 'support', 'admin')),
  region        text,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS products (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name          text NOT NULL,
  description   text NOT NULL DEFAULT '',
  price_kopecks bigint NOT NULL CHECK (price_kopecks >= 0),
  currency      text NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR')),
  stock         integer NOT NULL DEFAULT 0 CHECK (stock >= 0),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cart_items (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  quantity   integer NOT NULL CHECK (quantity > 0),
  UNIQUE (user_id, product_id)
);

CREATE TABLE IF NOT EXISTS orders (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL REFERENCES users(id),
  status         text NOT NULL DEFAULT 'pending_payment'
                 CHECK (status IN ('pending_payment', 'paid', 'delivered', 'cancelled')),
  subtotal_kopecks bigint NOT NULL CHECK (subtotal_kopecks >= 0),
  discount_kopecks bigint NOT NULL DEFAULT 0 CHECK (discount_kopecks >= 0),
  promo_code       text,
  total_kopecks    bigint NOT NULL CHECK (total_kopecks >= 0),
  currency         text NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR')),
  assembly_started_at timestamptz,
  cancellation_reason text,
  delivery_region text,
  delivery_street text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS order_items (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id           uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id         uuid NOT NULL REFERENCES products(id),
  product_name       text NOT NULL,
  unit_price_kopecks bigint NOT NULL CHECK (unit_price_kopecks >= 0),
  quantity           integer NOT NULL CHECK (quantity > 0),
  currency           text NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR'))
);

CREATE TABLE IF NOT EXISTS payments (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id        uuid NOT NULL REFERENCES orders(id),
  amount_kopecks  bigint NOT NULL CHECK (amount_kopecks >= 0),
  currency        text NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR')),
  status          text NOT NULL CHECK (status IN ('pending', 'succeeded', 'failed')),
  method          text NOT NULL DEFAULT 'card' CHECK (method IN ('card', 'paypal')),
  transaction_id  text,
  approval_url    text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS refunds (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id        uuid NOT NULL REFERENCES orders(id),
  payment_id      uuid NOT NULL REFERENCES payments(id),
  method          text NOT NULL CHECK (method IN ('card', 'paypal')),
  amount_kopecks  bigint NOT NULL CHECK (amount_kopecks > 0),
  currency        text NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR')),
  reason          text NOT NULL,
  returned_items  jsonb NOT NULL DEFAULT '[]',
  group_id        uuid NOT NULL DEFAULT gen_random_uuid(),
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'succeeded', 'failed')),
  transaction_id  text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_orders_user_id ON orders(user_id);
CREATE INDEX IF NOT EXISTS idx_order_items_order_id ON order_items(order_id);
CREATE INDEX IF NOT EXISTS idx_cart_items_user_id ON cart_items(user_id);
CREATE INDEX IF NOT EXISTS idx_payments_order_id ON payments(order_id);
CREATE INDEX IF NOT EXISTS idx_refunds_order_id ON refunds(order_id);
CREATE INDEX IF NOT EXISTS idx_refunds_payment_id ON refunds(payment_id);

-- Migration for existing databases (idempotent): add payment method columns.
ALTER TABLE payments ADD COLUMN IF NOT EXISTS method text NOT NULL DEFAULT 'card'
  CHECK (method IN ('card', 'paypal'));
ALTER TABLE payments ADD COLUMN IF NOT EXISTS approval_url text;

-- Migration for existing orders tables: allow the 'delivered' status.
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
ALTER TABLE orders ADD CONSTRAINT orders_status_check
  CHECK (status IN ('pending_payment', 'paid', 'delivered', 'cancelled'));

-- Migration for existing databases (idempotent): allow manager and support roles.
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check
  CHECK (role IN ('customer', 'manager', 'support', 'admin'));

-- Migration for existing databases (idempotent): add currency columns.
ALTER TABLE products ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'RUB'
  CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE orders ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'RUB'
  CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'RUB'
  CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE payments ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'RUB'
  CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'RUB'
  CHECK (currency IN ('RUB', 'USD', 'EUR'));

-- Migration for existing databases (idempotent): assembly marker, cancellation reason.
-- Refunds carry the cancellation reason; start with a placeholder for pre-existing refunds.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS assembly_started_at timestamptz;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancellation_reason text;
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS reason text NOT NULL DEFAULT 'Legacy refund — no reason recorded';
-- Tighten the legacy default to a non-empty constraint once all rows are migrated.
ALTER TABLE refunds ALTER COLUMN reason SET NOT NULL;

-- Migration for existing databases (idempotent): subtotal / discount / promo code.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS subtotal_kopecks bigint;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_kopecks bigint;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS promo_code text;
UPDATE orders SET subtotal_kopecks = total_kopecks WHERE subtotal_kopecks IS NULL;
UPDATE orders SET discount_kopecks = 0 WHERE discount_kopecks IS NULL;
ALTER TABLE orders ALTER COLUMN subtotal_kopecks SET NOT NULL;
ALTER TABLE orders ALTER COLUMN discount_kopecks SET NOT NULL;

-- Migration for existing databases (idempotent): user region + delivery address.
ALTER TABLE users ADD COLUMN IF NOT EXISTS region text;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_region text;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_street text;

-- Migration for existing databases (idempotent): returned items on refunds.
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS returned_items jsonb NOT NULL DEFAULT '[]';
-- Migration for existing databases (idempotent): shared refund-operation group id.
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS group_id uuid;
UPDATE refunds SET group_id = id WHERE group_id IS NULL;
ALTER TABLE refunds ALTER COLUMN group_id SET DEFAULT gen_random_uuid();
ALTER TABLE refunds ALTER COLUMN group_id SET NOT NULL;
