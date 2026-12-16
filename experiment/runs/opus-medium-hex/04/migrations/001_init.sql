-- Каждый ограниченный контекст владеет своей схемой.
-- Внешних ключей между схемами нет: контексты не связаны на уровне БД.

CREATE SCHEMA IF NOT EXISTS users;
CREATE SCHEMA IF NOT EXISTS catalog;
CREATE SCHEMA IF NOT EXISTS orders;
CREATE SCHEMA IF NOT EXISTS payments;

-- users -----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users.users (
    id            TEXT PRIMARY KEY,
    email         TEXT        NOT NULL UNIQUE,
    password_hash TEXT        NOT NULL,
    role          TEXT        NOT NULL CHECK (role IN ('customer', 'admin')),
    created_at    TIMESTAMPTZ NOT NULL
);

-- catalog ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS catalog.products (
    id            TEXT PRIMARY KEY,
    name          TEXT        NOT NULL,
    description   TEXT        NOT NULL DEFAULT '',
    price_kopecks BIGINT      NOT NULL CHECK (price_kopecks >= 0),
    stock         INTEGER     NOT NULL CHECK (stock >= 0),
    created_at    TIMESTAMPTZ NOT NULL,
    updated_at    TIMESTAMPTZ NOT NULL
);

-- orders ----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS orders.cart_items (
    customer_id TEXT    NOT NULL,
    product_id  TEXT    NOT NULL,
    quantity    INTEGER NOT NULL CHECK (quantity > 0),
    PRIMARY KEY (customer_id, product_id)
);

CREATE TABLE IF NOT EXISTS orders.orders (
    id            TEXT PRIMARY KEY,
    customer_id   TEXT        NOT NULL,
    status        TEXT        NOT NULL CHECK (status IN ('PENDING_PAYMENT', 'PAID', 'CANCELLED')),
    total_kopecks BIGINT      NOT NULL CHECK (total_kopecks >= 0),
    payment_id    TEXT,
    created_at    TIMESTAMPTZ NOT NULL,
    paid_at       TIMESTAMPTZ,
    cancelled_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS orders_customer_idx ON orders.orders (customer_id, created_at DESC);

CREATE TABLE IF NOT EXISTS orders.order_lines (
    order_id           TEXT    NOT NULL REFERENCES orders.orders (id) ON DELETE CASCADE,
    product_id         TEXT    NOT NULL,
    product_name       TEXT    NOT NULL,
    unit_price_kopecks BIGINT  NOT NULL CHECK (unit_price_kopecks >= 0),
    quantity           INTEGER NOT NULL CHECK (quantity > 0),
    PRIMARY KEY (order_id, product_id)
);

-- payments --------------------------------------------------------------
CREATE TABLE IF NOT EXISTS payments.payments (
    id                      TEXT PRIMARY KEY,
    order_id                TEXT        NOT NULL,
    customer_id             TEXT        NOT NULL,
    amount_kopecks          BIGINT      NOT NULL CHECK (amount_kopecks >= 0),
    status                  TEXT        NOT NULL CHECK (status IN ('SUCCEEDED', 'DECLINED')),
    card_last4              TEXT        NOT NULL,
    provider_transaction_id TEXT,
    failure_reason          TEXT,
    created_at              TIMESTAMPTZ NOT NULL
);
-- Заказ может быть успешно оплачен только один раз.
CREATE UNIQUE INDEX IF NOT EXISTS payments_one_success_per_order
    ON payments.payments (order_id) WHERE status = 'SUCCEEDED';
