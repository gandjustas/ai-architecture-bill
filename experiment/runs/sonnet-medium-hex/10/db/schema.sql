-- Таблицы разных контекстов не связаны внешними ключами: контексты слабо связаны.
-- Все цены хранятся в копейках (BIGINT).

CREATE TABLE IF NOT EXISTS users (
  id            UUID PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('customer', 'admin')),
  created_at    TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS products (
  id           UUID PRIMARY KEY,
  name         TEXT NOT NULL,
  description  TEXT NOT NULL DEFAULT '',
  price_kopecks BIGINT NOT NULL CHECK (price_kopecks >= 0),
  stock        INTEGER NOT NULL CHECK (stock >= 0),
  created_at   TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS cart_items (
  user_id    UUID NOT NULL,
  product_id UUID NOT NULL,
  quantity   INTEGER NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (user_id, product_id)
);

CREATE TABLE IF NOT EXISTS orders (
  id            UUID PRIMARY KEY,
  user_id       UUID NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('pending_payment', 'paid', 'delivered', 'cancelled')),
  total_kopecks BIGINT NOT NULL CHECK (total_kopecks >= 0),
  created_at    TIMESTAMPTZ NOT NULL,
  updated_at    TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS orders_user_idx ON orders (user_id);

CREATE TABLE IF NOT EXISTS order_items (
  order_id      UUID NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  product_id    UUID NOT NULL,
  name          TEXT NOT NULL,
  unit_kopecks  BIGINT NOT NULL CHECK (unit_kopecks >= 0),
  quantity      INTEGER NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (order_id, product_id)
);

CREATE TABLE IF NOT EXISTS payments (
  id             UUID PRIMARY KEY,
  order_id       UUID NOT NULL,
  user_id        UUID NOT NULL,
  amount_kopecks BIGINT NOT NULL CHECK (amount_kopecks >= 0),
  method         TEXT NOT NULL CHECK (method IN ('card', 'paypal')),
  status         TEXT NOT NULL CHECK (status IN ('succeeded', 'failed')),
  payer_ref      TEXT NOT NULL,
  transaction_id TEXT,
  failure_reason TEXT,
  created_at     TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS payments_order_idx ON payments (order_id);

CREATE TABLE IF NOT EXISTS refunds (
  id             UUID PRIMARY KEY,
  payment_id     UUID NOT NULL,
  order_id       UUID NOT NULL,
  amount_kopecks BIGINT NOT NULL CHECK (amount_kopecks >= 0),
  method         TEXT NOT NULL CHECK (method IN ('card', 'paypal')),
  status         TEXT NOT NULL CHECK (status IN ('succeeded', 'failed')),
  transaction_id TEXT,
  failure_reason TEXT,
  created_at     TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS refunds_order_idx ON refunds (order_id);

-- Многовалютность: валюта цены товара, заказа, платежа и возврата (по умолчанию RUB для старых данных).
ALTER TABLE products ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE orders   ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE payments ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE refunds  ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR'));

-- Роли: customer, manager, support, admin.
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('customer', 'manager', 'support', 'admin'));

-- Сборка заказа и причина отмены.
ALTER TABLE orders  ADD COLUMN IF NOT EXISTS assembly_started BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE orders  ADD COLUMN IF NOT EXISTS cancellation_reason TEXT;
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS cancellation_reason TEXT NOT NULL DEFAULT '';

-- Скидки: total_kopecks хранит сумму ПОСЛЕ скидки.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_kopecks BIGINT NOT NULL DEFAULT 0 CHECK (discount_kopecks >= 0);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS promo_code TEXT;

-- Регионы: пользователь, адрес доставки заказа и денормализованный регион заказа в платеже.
ALTER TABLE users    ADD COLUMN IF NOT EXISTS region TEXT;
ALTER TABLE orders   ADD COLUMN IF NOT EXISTS delivery_region TEXT NOT NULL DEFAULT '';
ALTER TABLE orders   ADD COLUMN IF NOT EXISTS delivery_address JSONB;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS order_region TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS orders_region_idx ON orders (delivery_region);
CREATE INDEX IF NOT EXISTS payments_region_idx ON payments (order_region);

-- Частичные возвраты: сколько единиц позиции возвращено и сколько денег возвращено по заказу за позиции.
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS returned_quantity INTEGER NOT NULL DEFAULT 0 CHECK (returned_quantity >= 0);
ALTER TABLE orders      ADD COLUMN IF NOT EXISTS refunded_kopecks BIGINT NOT NULL DEFAULT 0 CHECK (refunded_kopecks >= 0);
