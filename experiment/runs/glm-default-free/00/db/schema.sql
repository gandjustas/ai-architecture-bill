-- Схема БД сервиса заказов интернет-магазина.
-- Идемпотентна: безопасно запускать повторно (автоматически при старте, если INIT_DB=true).
-- Все денежные значения хранятся в копейках (целые числа, BIGINT).

CREATE TABLE IF NOT EXISTS users (
    id            BIGSERIAL PRIMARY KEY,
    email         TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    name          TEXT NOT NULL,
    role          TEXT NOT NULL CHECK (role IN ('customer', 'admin')),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS products (
    id            BIGSERIAL PRIMARY KEY,
    name          TEXT NOT NULL,
    description   TEXT,
    price_kopecks BIGINT  NOT NULL CHECK (price_kopecks >= 0),
    stock         INTEGER NOT NULL CHECK (stock >= 0),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cart_items (
    user_id    BIGINT  NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    product_id BIGINT  NOT NULL REFERENCES products (id) ON DELETE CASCADE,
    quantity   INTEGER NOT NULL CHECK (quantity > 0),
    PRIMARY KEY (user_id, product_id)
);

CREATE TABLE IF NOT EXISTS orders (
    id            BIGSERIAL PRIMARY KEY,
    user_id       BIGINT NOT NULL REFERENCES users (id),
    status        TEXT   NOT NULL CHECK (status IN ('pending_payment', 'paid', 'cancelled')),
    total_kopecks BIGINT NOT NULL CHECK (total_kopecks >= 0),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    paid_at       TIMESTAMPTZ,
    cancelled_at  TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS order_items (
    id                 BIGSERIAL PRIMARY KEY,
    order_id           BIGINT NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
    product_id         BIGINT NOT NULL REFERENCES products (id),
    product_name       TEXT   NOT NULL,          -- снимок названия на момент заказа
    unit_price_kopecks BIGINT NOT NULL CHECK (unit_price_kopecks >= 0), -- снимок цены на момент заказа
    quantity           INTEGER NOT NULL CHECK (quantity > 0)
);

CREATE TABLE IF NOT EXISTS payments (
    id             BIGSERIAL PRIMARY KEY,
    order_id       BIGINT NOT NULL REFERENCES orders (id),
    amount_kopecks BIGINT NOT NULL CHECK (amount_kopecks >= 0),
    status         TEXT   NOT NULL CHECK (status IN ('succeeded', 'failed')),
    card_last4     TEXT   NOT NULL,  -- данные карты (CVC и т.п.) не храним
    transaction_id TEXT   NOT NULL,
    message        TEXT   NOT NULL,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_orders_user_id     ON orders (user_id);
CREATE INDEX IF NOT EXISTS idx_orders_status      ON orders (status);
CREATE INDEX IF NOT EXISTS idx_order_items_order  ON order_items (order_id);
CREATE INDEX IF NOT EXISTS idx_payments_order     ON payments (order_id);
CREATE INDEX IF NOT EXISTS idx_products_name      ON products (name);
