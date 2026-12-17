-- Схема БД. Цены хранятся в целых числах копеек (BIGINT).

CREATE TABLE IF NOT EXISTS schema_migrations (
    name       TEXT PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- users
CREATE TABLE IF NOT EXISTS users (
    id            UUID PRIMARY KEY,
    email         TEXT NOT NULL UNIQUE,
    name          TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role          TEXT NOT NULL CHECK (role IN ('customer', 'admin')),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- -------------------------------------------------------------- catalog
CREATE TABLE IF NOT EXISTS products (
    id             UUID PRIMARY KEY,
    name           TEXT NOT NULL,
    description    TEXT,
    price_kopecks  BIGINT  NOT NULL CHECK (price_kopecks >= 0),
    stock          INTEGER NOT NULL CHECK (stock >= 0),
    active         BOOLEAN NOT NULL DEFAULT TRUE,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------- cart
CREATE TABLE IF NOT EXISTS carts (
    user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    items   JSONB NOT NULL DEFAULT '[]'::jsonb
);

-- ---------------------------------------------------------------- orders
CREATE TABLE IF NOT EXISTS orders (
    id             UUID PRIMARY KEY,
    user_id        UUID NOT NULL REFERENCES users(id),
    status         TEXT NOT NULL CHECK (status IN ('pending_payment', 'paid', 'cancelled')),
    total_kopecks  BIGINT NOT NULL CHECK (total_kopecks >= 0),
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_orders_user_id ON orders (user_id);

CREATE TABLE IF NOT EXISTS order_items (
    id             UUID PRIMARY KEY,
    order_id       UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    product_id     UUID NOT NULL,
    name           TEXT NOT NULL,
    price_kopecks  BIGINT NOT NULL CHECK (price_kopecks >= 0),
    quantity       INTEGER NOT NULL CHECK (quantity > 0)
);

CREATE INDEX IF NOT EXISTS idx_order_items_order_id ON order_items (order_id);

-- -------------------------------------------------------------- payments
CREATE TABLE IF NOT EXISTS payments (
    id             UUID PRIMARY KEY,
    order_id       UUID NOT NULL REFERENCES orders(id),
    amount_kopecks BIGINT NOT NULL CHECK (amount_kopecks >= 0),
    status         TEXT NOT NULL CHECK (status IN ('pending', 'succeeded', 'failed')),
    card_last4     TEXT,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_payments_order_id ON payments (order_id);
