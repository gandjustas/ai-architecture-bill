-- Schema for the shop order service. Idempotent: safe to run repeatedly.
-- All money amounts are stored in kopecks (integer minor units).

CREATE TABLE IF NOT EXISTS users (
    id            BIGSERIAL PRIMARY KEY,
    email         TEXT        NOT NULL UNIQUE CHECK (email = lower(email)),
    password_hash TEXT        NOT NULL,
    role          TEXT        NOT NULL DEFAULT 'customer' CHECK (role IN ('customer', 'admin')),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS products (
    id            BIGSERIAL PRIMARY KEY,
    name          TEXT        NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
    description   TEXT        NOT NULL DEFAULT '',
    price_kopecks BIGINT      NOT NULL CHECK (price_kopecks >= 0),
    stock         INTEGER     NOT NULL CHECK (stock >= 0),
    is_active     BOOLEAN     NOT NULL DEFAULT TRUE,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cart_items (
    user_id    BIGINT      NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    product_id BIGINT      NOT NULL REFERENCES products (id),
    quantity   INTEGER     NOT NULL CHECK (quantity > 0),
    added_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, product_id)
);

-- Order lifecycle:
--   awaiting_payment -> payment_processing -> paid
--                    \                    \-> awaiting_payment (declined)
--                     \-> cancelled (stock returned)
CREATE TABLE IF NOT EXISTS orders (
    id            BIGSERIAL PRIMARY KEY,
    user_id       BIGINT      NOT NULL REFERENCES users (id),
    status        TEXT        NOT NULL CHECK (status IN ('awaiting_payment', 'payment_processing', 'paid', 'cancelled')),
    total_kopecks BIGINT      NOT NULL CHECK (total_kopecks >= 0),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    paid_at       TIMESTAMPTZ,
    cancelled_at  TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS orders_user_id_idx ON orders (user_id, id DESC);
CREATE INDEX IF NOT EXISTS orders_status_idx ON orders (status);

-- Name and price are snapshotted at checkout so later catalog edits do not change past orders.
CREATE TABLE IF NOT EXISTS order_items (
    order_id           BIGINT  NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
    product_id         BIGINT  NOT NULL REFERENCES products (id),
    product_name       TEXT    NOT NULL,
    unit_price_kopecks BIGINT  NOT NULL CHECK (unit_price_kopecks >= 0),
    quantity           INTEGER NOT NULL CHECK (quantity > 0),
    PRIMARY KEY (order_id, product_id)
);

-- One row per payment attempt. Full card numbers are never stored.
CREATE TABLE IF NOT EXISTS payments (
    id                  BIGSERIAL PRIMARY KEY,
    order_id            BIGINT      NOT NULL REFERENCES orders (id),
    amount_kopecks      BIGINT      NOT NULL CHECK (amount_kopecks >= 0),
    status              TEXT        NOT NULL CHECK (status IN ('succeeded', 'declined', 'error')),
    provider_payment_id TEXT,
    card_last4          CHAR(4)     NOT NULL,
    failure_reason      TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS payments_order_id_idx ON payments (order_id);
-- An order can be successfully paid only once.
CREATE UNIQUE INDEX IF NOT EXISTS payments_one_success_per_order
    ON payments (order_id) WHERE status = 'succeeded';
