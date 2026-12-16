-- Все цены и суммы — в копейках.

CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'buyer' CHECK (role IN ('buyer', 'manager', 'support', 'admin')),
  region        TEXT  -- регион сотрудника (менеджер, поддержка, администратор); без региона заказов не видно
);

CREATE TABLE IF NOT EXISTS products (
  id            SERIAL PRIMARY KEY,
  name          TEXT NOT NULL,
  price_kopecks INTEGER NOT NULL CHECK (price_kopecks >= 0), -- в минорных единицах валюты
  currency      TEXT NOT NULL CHECK (currency IN ('RUB', 'USD', 'EUR')),
  stock        INTEGER NOT NULL CHECK (stock >= 0)
);

CREATE TABLE IF NOT EXISTS cart_items (
  user_id    INTEGER NOT NULL REFERENCES users(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  quantity   INTEGER NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (user_id, product_id)
);

CREATE TABLE IF NOT EXISTS orders (
  id            SERIAL PRIMARY KEY,
  user_id       INTEGER NOT NULL REFERENCES users(id),
  status        TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'paid', 'delivered', 'cancelled')),
  subtotal_kopecks INTEGER NOT NULL,         -- сумма позиций до скидки
  discount_kopecks INTEGER NOT NULL DEFAULT 0,
  promo_code    TEXT,
  total_kopecks INTEGER NOT NULL,            -- к оплате: сумма после скидки
  currency      TEXT NOT NULL CHECK (currency IN ('RUB', 'USD', 'EUR')),
  delivery_region  TEXT NOT NULL,            -- регион из адреса доставки
  delivery_address TEXT NOT NULL,
  assembly_started BOOLEAN NOT NULL DEFAULT false,
  cancel_reason TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Успешные платежи по заказу (их может быть несколько).
-- refunded_kopecks — сколько по платежу уже возвращено; когда возвращён целиком, статус refunded.
CREATE TABLE IF NOT EXISTS payments (
  id                  SERIAL PRIMARY KEY,
  order_id            INTEGER NOT NULL REFERENCES orders(id),
  method              TEXT NOT NULL CHECK (method IN ('card', 'paypal')),
  provider_payment_id TEXT NOT NULL,
  amount_kopecks      INTEGER NOT NULL CHECK (amount_kopecks > 0),
  refunded_kopecks    INTEGER NOT NULL DEFAULT 0,
  status              TEXT NOT NULL DEFAULT 'succeeded' CHECK (status IN ('succeeded', 'refunded')),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (refunded_kopecks >= 0 AND refunded_kopecks <= amount_kopecks)
);

-- Возвраты: по заказу их может быть несколько, а один возврат может затрагивать несколько платежей.
CREATE TABLE IF NOT EXISTS refunds (
  id                 SERIAL PRIMARY KEY,
  order_id           INTEGER NOT NULL REFERENCES orders(id),
  payment_id         INTEGER NOT NULL REFERENCES payments(id),
  amount_kopecks     INTEGER NOT NULL CHECK (amount_kopecks > 0),
  provider_refund_id TEXT NOT NULL,
  reason             TEXT NOT NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS order_items (
  order_id          INTEGER NOT NULL REFERENCES orders(id),
  product_id        INTEGER NOT NULL REFERENCES products(id),
  name              TEXT NOT NULL,
  price_kopecks     INTEGER NOT NULL,
  quantity          INTEGER NOT NULL,
  refunded_quantity INTEGER NOT NULL DEFAULT 0 CHECK (refunded_quantity >= 0 AND refunded_quantity <= quantity),
  PRIMARY KEY (order_id, product_id)
);
