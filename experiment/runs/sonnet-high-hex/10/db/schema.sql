-- Схема БД. Контексты не связаны внешними ключами между собой:
-- ссылки на чужие агрегаты (user_id, product_id, order_id) хранятся как обычные значения.
-- Все суммы хранятся в копейках (BIGINT).

-- ===== users =====
CREATE TABLE IF NOT EXISTS users (
  id            UUID PRIMARY KEY,
  email         TEXT        NOT NULL UNIQUE,
  name          TEXT        NOT NULL,
  password_hash TEXT        NOT NULL,
  role          TEXT        NOT NULL CHECK (role IN ('customer', 'manager', 'support', 'admin')),
  -- регион пользователя (нормализованный: без лишних пробелов, в нижнем регистре); у сотрудников обязателен
  region        TEXT,
  created_at    TIMESTAMPTZ NOT NULL,
  CHECK (role = 'customer' OR region IS NOT NULL)
);

-- ===== catalog =====
CREATE TABLE IF NOT EXISTS products (
  id             UUID PRIMARY KEY,
  name           TEXT        NOT NULL,
  description    TEXT        NOT NULL DEFAULT '',
  price_kopecks  BIGINT      NOT NULL CHECK (price_kopecks >= 0),  -- минимальные единицы валюты (копейки, центы)
  currency       TEXT        NOT NULL CHECK (currency IN ('RUB', 'USD', 'EUR')),
  stock         INTEGER     NOT NULL CHECK (stock >= 0),
  created_at     TIMESTAMPTZ NOT NULL,
  updated_at     TIMESTAMPTZ NOT NULL
);

-- ===== orders (корзина и заказы) =====
CREATE TABLE IF NOT EXISTS cart_items (
  customer_id UUID    NOT NULL,
  product_id  UUID    NOT NULL,
  quantity    INTEGER NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (customer_id, product_id)
);

CREATE TABLE IF NOT EXISTS orders (
  id             UUID PRIMARY KEY,
  customer_id    UUID        NOT NULL,
  -- адрес доставки, указанный при оформлении; delivery_region - регион заказа (нормализованный)
  delivery_region      TEXT  NOT NULL,
  delivery_city        TEXT  NOT NULL,
  delivery_street      TEXT  NOT NULL,
  delivery_building    TEXT  NOT NULL,
  delivery_apartment   TEXT,
  delivery_postal_code TEXT,
  status         TEXT        NOT NULL CHECK (status IN
                   ('PENDING_PAYMENT', 'PAYMENT_IN_PROGRESS', 'PAID', 'REFUND_IN_PROGRESS', 'DELIVERED', 'CANCELLED')),
  total_kopecks  BIGINT      NOT NULL CHECK (total_kopecks >= 0),   -- итог к оплате: сумма позиций минус скидка
  discount_kopecks BIGINT    NOT NULL DEFAULT 0 CHECK (discount_kopecks >= 0),
  discount_percent INTEGER   NOT NULL DEFAULT 0 CHECK (discount_percent BETWEEN 0 AND 50),
  promo_code     TEXT,
  discount_rule  TEXT        CHECK (discount_rule IN ('VOLUME', 'PROMO_CODE')),
  -- оплата по частям: успешные платежи и платежи «в пути»; переплаты быть не может
  paid_kopecks    BIGINT     NOT NULL DEFAULT 0 CHECK (paid_kopecks >= 0),
  pending_kopecks BIGINT     NOT NULL DEFAULT 0 CHECK (pending_kopecks >= 0),
  CHECK (paid_kopecks + pending_kopecks <= total_kopecks),
  -- возвраты: сколько денег вернули покупателю (не больше оплаченного) и зачёт за частично выполненные возвраты
  refunded_kopecks           BIGINT NOT NULL DEFAULT 0 CHECK (refunded_kopecks >= 0),
  item_refund_credit_kopecks BIGINT NOT NULL DEFAULT 0 CHECK (item_refund_credit_kopecks >= 0),
  CHECK (refunded_kopecks <= paid_kopecks),
  currency       TEXT        NOT NULL CHECK (currency IN ('RUB', 'USD', 'EUR')),
  created_at     TIMESTAMPTZ NOT NULL,
  paid_at       TIMESTAMPTZ,
  assembly_started_at TIMESTAMPTZ,  -- признак «сборка начата»: после него отмена невозможна
  delivered_at   TIMESTAMPTZ,
  cancelled_at   TIMESTAMPTZ,
  cancellation_reason TEXT
);
CREATE INDEX IF NOT EXISTS orders_customer_idx ON orders (customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS orders_region_idx ON orders (delivery_region, created_at DESC);

CREATE TABLE IF NOT EXISTS order_items (
  order_id           UUID    NOT NULL REFERENCES orders (id),
  product_id         UUID    NOT NULL,
  product_name       TEXT    NOT NULL,
  unit_price_kopecks BIGINT  NOT NULL CHECK (unit_price_kopecks >= 0),
  quantity           INTEGER NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (order_id, product_id)
);

-- Возвраты денег за часть позиций заказа (без отмены): по одному заказу их может быть несколько
CREATE TABLE IF NOT EXISTS order_item_refunds (
  id               UUID PRIMARY KEY,
  order_id         UUID        NOT NULL REFERENCES orders (id),
  items            JSONB       NOT NULL,   -- [{productId, quantity}]
  amount_kopecks   BIGINT      NOT NULL CHECK (amount_kopecks >= 0),  -- стоимость позиций с учётом скидки заказа
  credit_kopecks   BIGINT      NOT NULL DEFAULT 0 CHECK (credit_kopecks >= 0),
  reason           TEXT        NOT NULL,
  status           TEXT        NOT NULL CHECK (status IN ('PENDING', 'SUCCEEDED', 'FAILED')),
  refunded_kopecks BIGINT      NOT NULL DEFAULT 0 CHECK (refunded_kopecks >= 0),  -- сколько денег реально вернули
  failure_reason   TEXT,
  requested_by     UUID        NOT NULL,
  created_at       TIMESTAMPTZ NOT NULL,
  completed_at     TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS order_item_refunds_order_idx ON order_item_refunds (order_id, created_at);
-- Не больше одного возврата за позиции «в процессе» на заказ
CREATE UNIQUE INDEX IF NOT EXISTS order_item_refunds_one_pending_idx ON order_item_refunds (order_id) WHERE status = 'PENDING';

-- ===== payments =====
CREATE TABLE IF NOT EXISTS payments (
  id              UUID PRIMARY KEY,
  order_id        UUID        NOT NULL,
  customer_id     UUID        NOT NULL,
  -- регион заказа (снимок на момент платежа): по нему поддержка видит платежи только своего региона
  region          TEXT        NOT NULL,
  amount_kopecks  BIGINT      NOT NULL CHECK (amount_kopecks >= 0),
  currency        TEXT        NOT NULL CHECK (currency IN ('RUB', 'USD', 'EUR')),
  method          TEXT        NOT NULL CHECK (method IN ('card', 'paypal')),
  -- маскированная подпись плательщика: **** 4242 или j***@example.com
  payer_reference TEXT        NOT NULL,
  status         TEXT        NOT NULL CHECK (status IN ('PENDING', 'SUCCEEDED', 'FAILED', 'REFUNDED')),
  -- сколько уже возвращено по платежу (возвраты частичные); REFUNDED - когда возвращено всё
  refunded_kopecks BIGINT    NOT NULL DEFAULT 0 CHECK (refunded_kopecks >= 0 AND refunded_kopecks <= amount_kopecks),
  transaction_id  TEXT,
  failure_reason  TEXT,
  created_at      TIMESTAMPTZ NOT NULL,
  completed_at    TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS payments_order_idx ON payments (order_id);
CREATE INDEX IF NOT EXISTS payments_region_idx ON payments (region, created_at DESC);

CREATE TABLE IF NOT EXISTS refunds (
  id                 UUID PRIMARY KEY,
  payment_id         UUID        NOT NULL REFERENCES payments (id),
  order_id           UUID        NOT NULL,
  customer_id        UUID        NOT NULL,
  amount_kopecks     BIGINT      NOT NULL CHECK (amount_kopecks >= 0),
  currency           TEXT        NOT NULL CHECK (currency IN ('RUB', 'USD', 'EUR')),
  method             TEXT        NOT NULL CHECK (method IN ('card', 'paypal')),
  reason             TEXT        NOT NULL,   -- причина отмены заказа, указанная отменяющим
  status             TEXT        NOT NULL CHECK (status IN ('PENDING', 'SUCCEEDED', 'FAILED')),
  provider_refund_id TEXT,
  failure_reason     TEXT,
  created_at         TIMESTAMPTZ NOT NULL,
  completed_at       TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS refunds_order_idx ON refunds (order_id);
