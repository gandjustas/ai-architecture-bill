-- Все денежные суммы хранятся в копейках (BIGINT).

CREATE TABLE IF NOT EXISTS users (
  id            BIGSERIAL PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'customer' CHECK (role IN ('customer', 'admin')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS products (
  id            BIGSERIAL PRIMARY KEY,
  name          TEXT NOT NULL,
  description   TEXT NOT NULL DEFAULT '',
  price_kopecks BIGINT NOT NULL CHECK (price_kopecks >= 0),
  stock         INTEGER NOT NULL CHECK (stock >= 0),
  active        BOOLEAN NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cart_items (
  user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id BIGINT NOT NULL REFERENCES products(id),
  quantity   INTEGER NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (user_id, product_id)
);

CREATE TABLE IF NOT EXISTS orders (
  id            BIGSERIAL PRIMARY KEY,
  user_id       BIGINT NOT NULL REFERENCES users(id),
  status        TEXT NOT NULL CHECK (status IN ('new', 'paid', 'cancelled')),
  total_kopecks BIGINT NOT NULL CHECK (total_kopecks >= 0),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  paid_at       TIMESTAMPTZ,
  cancelled_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS orders_user_idx ON orders(user_id);

CREATE TABLE IF NOT EXISTS order_items (
  id            BIGSERIAL PRIMARY KEY,
  order_id      BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id    BIGINT NOT NULL REFERENCES products(id),
  name          TEXT NOT NULL,            -- снимок названия на момент заказа
  price_kopecks BIGINT NOT NULL,          -- снимок цены на момент заказа
  quantity      INTEGER NOT NULL CHECK (quantity > 0)
);
CREATE INDEX IF NOT EXISTS order_items_order_idx ON order_items(order_id);

CREATE TABLE IF NOT EXISTS payments (
  id             BIGSERIAL PRIMARY KEY,
  order_id       BIGINT NOT NULL REFERENCES orders(id),
  amount_kopecks BIGINT NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('succeeded', 'declined')),
  gateway_ref    TEXT,
  card_last4     TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS payments_order_idx ON payments(order_id);

-- Способ оплаты (добавлено для PayPal; безопасно для уже созданных баз)
ALTER TABLE payments ADD COLUMN IF NOT EXISTS method TEXT NOT NULL DEFAULT 'card' CHECK (method IN ('card', 'paypal'));
ALTER TABLE payments ADD COLUMN IF NOT EXISTS payer_email TEXT;

-- Статус «доставлен» и время доставки
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ;
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
ALTER TABLE orders ADD CONSTRAINT orders_status_check CHECK (status IN ('new', 'paid', 'delivered', 'cancelled'));

-- Возвраты по оплаченным заказам (через того же провайдера, что и платёж)
CREATE TABLE IF NOT EXISTS refunds (
  id             BIGSERIAL PRIMARY KEY,
  order_id       BIGINT NOT NULL REFERENCES orders(id),
  payment_id     BIGINT NOT NULL REFERENCES payments(id),
  method         TEXT NOT NULL CHECK (method IN ('card', 'paypal')),
  amount_kopecks BIGINT NOT NULL,
  gateway_ref    TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS refunds_order_idx ON refunds(order_id);

-- Многовалютность. Суммы (колонки *_kopecks) хранятся в минимальных единицах валюты (копейки/центы).
ALTER TABLE products ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE orders   ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE payments ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE refunds  ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR'));

-- Роли: покупатель, менеджер, поддержка, администратор
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('customer', 'manager', 'support', 'admin'));

-- Сборка заказа и причина отмены
ALTER TABLE orders  ADD COLUMN IF NOT EXISTS picking_started_at TIMESTAMPTZ;
ALTER TABLE orders  ADD COLUMN IF NOT EXISTS cancel_reason TEXT;
ALTER TABLE orders  ADD COLUMN IF NOT EXISTS cancelled_by BIGINT REFERENCES users(id);
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS reason TEXT;

-- Скидки: total_kopecks — сумма к оплате (после скидки), subtotal_kopecks — до скидки
ALTER TABLE orders ADD COLUMN IF NOT EXISTS subtotal_kopecks BIGINT NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_kopecks BIGINT NOT NULL DEFAULT 0 CHECK (discount_kopecks >= 0);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS promo_code TEXT;
UPDATE orders SET subtotal_kopecks = total_kopecks WHERE subtotal_kopecks = 0 AND total_kopecks > 0;

-- Частичные оплаты: у платежа своя сумма; один платёж возвращается не более одного раза

-- Регионы: у пользователя (сотрудника) — регион работы, у заказа — регион доставки из адреса.
-- Регион хранится в нормализованном виде (trim, схлопнутые пробелы, нижний регистр).
ALTER TABLE users  ADD COLUMN IF NOT EXISTS region TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS region TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_address JSONB;
CREATE INDEX IF NOT EXISTS orders_region_idx ON orders(region);

-- Частичные возвраты: по одному платежу может быть несколько возвратов (уникальность payment_id снимается)
DROP INDEX IF EXISTS refunds_payment_uq;

ALTER TABLE order_items ADD COLUMN IF NOT EXISTS refunded_quantity INTEGER NOT NULL DEFAULT 0
  CHECK (refunded_quantity >= 0 AND refunded_quantity <= quantity);

-- Операция возврата за часть позиций (один запрос менеджера/админа); может распределяться на несколько платежей
CREATE TABLE IF NOT EXISTS order_returns (
  id             BIGSERIAL PRIMARY KEY,
  order_id       BIGINT NOT NULL REFERENCES orders(id),
  amount_kopecks BIGINT NOT NULL CHECK (amount_kopecks > 0),
  currency       TEXT NOT NULL,
  reason         TEXT NOT NULL,
  created_by     BIGINT NOT NULL REFERENCES users(id),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS order_returns_order_idx ON order_returns(order_id);

CREATE TABLE IF NOT EXISTS order_return_items (
  return_id     BIGINT NOT NULL REFERENCES order_returns(id) ON DELETE CASCADE,
  order_item_id BIGINT NOT NULL REFERENCES order_items(id),
  quantity      INTEGER NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (return_id, order_item_id)
);

ALTER TABLE refunds ADD COLUMN IF NOT EXISTS return_id BIGINT REFERENCES order_returns(id);
