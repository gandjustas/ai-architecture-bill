-- Schema text copied verbatim from src/db.ts (SCHEMA), with the single statement
-- "ALTER TABLE payments ADD COLUMN IF NOT EXISTS refunded_kopecks ..." moved from before
-- CREATE TABLE payments to right after it. Applied via psql before starting the service.

CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('buyer', 'manager', 'support', 'admin')),
  region TEXT NOT NULL DEFAULT 'unknown',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS products (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  price_kopecks INTEGER NOT NULL CHECK (price_kopecks >= 0),
  currency TEXT NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR')),
  stock INTEGER NOT NULL CHECK (stock >= 0)
);

CREATE TABLE IF NOT EXISTS cart_items (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (user_id, product_id)
);

CREATE TABLE IF NOT EXISTS orders (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  status TEXT NOT NULL CHECK (status IN ('pending', 'paid', 'delivered', 'cancelled')),
  subtotal_kopecks INTEGER NOT NULL CHECK (subtotal_kopecks >= 0),
  discount_kopecks INTEGER NOT NULL DEFAULT 0 CHECK (discount_kopecks >= 0),
  promo_code TEXT,
  total_kopecks INTEGER NOT NULL CHECK (total_kopecks >= 0),
  currency TEXT NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR')),
  assembly_started BOOLEAN NOT NULL DEFAULT FALSE,
  cancellation_reason TEXT,
  delivery_region TEXT NOT NULL DEFAULT 'unknown',
  delivery_address JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  paid_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS order_items (
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  price_kopecks INTEGER NOT NULL CHECK (price_kopecks >= 0),
  refunded_quantity INTEGER NOT NULL DEFAULT 0 CHECK (refunded_quantity >= 0),
  PRIMARY KEY (order_id, product_id)
);

ALTER TABLE orders DROP COLUMN IF EXISTS payment_method;
ALTER TABLE orders DROP COLUMN IF EXISTS payment_transaction_id;
ALTER TABLE orders DROP COLUMN IF EXISTS refund_transaction_id;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS assembly_started BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancellation_reason TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS subtotal_kopecks INTEGER;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_kopecks INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS promo_code TEXT;
UPDATE orders SET subtotal_kopecks = total_kopecks WHERE subtotal_kopecks IS NULL;
ALTER TABLE products ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB'
  CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE orders ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB'
  CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE users ADD COLUMN IF NOT EXISTS region TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_region TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_address JSONB;
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS refunded_quantity INTEGER NOT NULL DEFAULT 0;

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check
  CHECK (role IN ('buyer', 'manager', 'support', 'admin'));

ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
ALTER TABLE orders ADD CONSTRAINT orders_status_check
  CHECK (status IN ('pending', 'paid', 'delivered', 'cancelled'));

CREATE TABLE IF NOT EXISTS payments (
  id SERIAL PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  method TEXT NOT NULL CHECK (method IN ('card', 'paypal')),
  amount_kopecks INTEGER NOT NULL CHECK (amount_kopecks > 0),
  currency TEXT NOT NULL CHECK (currency IN ('RUB', 'USD', 'EUR')),
  transaction_id TEXT NOT NULL,
  refund_transaction_id TEXT,
  refunded_kopecks INTEGER NOT NULL DEFAULT 0 CHECK (refunded_kopecks >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE payments ADD COLUMN IF NOT EXISTS refunded_kopecks INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS refunds (
  id SERIAL PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  amount_kopecks INTEGER NOT NULL CHECK (amount_kopecks > 0),
  currency TEXT NOT NULL CHECK (currency IN ('RUB', 'USD', 'EUR')),
  reason TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS refund_items (
  refund_id INTEGER NOT NULL REFERENCES refunds(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  amount_kopecks INTEGER NOT NULL CHECK (amount_kopecks >= 0),
  PRIMARY KEY (refund_id, product_id)
);

CREATE TABLE IF NOT EXISTS refund_allocations (
  id SERIAL PRIMARY KEY,
  refund_id INTEGER NOT NULL REFERENCES refunds(id) ON DELETE CASCADE,
  payment_id INTEGER NOT NULL REFERENCES payments(id),
  amount_kopecks INTEGER NOT NULL CHECK (amount_kopecks > 0),
  provider_refund_id TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notifications (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  message TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
