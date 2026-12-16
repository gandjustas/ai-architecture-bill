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
--   awaiting_payment -> payment_processing -> paid -> delivered (final)
--         |                  \-> awaiting_payment (declined)
--         |                                  paid -> refund_processing -> cancelled (refunded)
--         |                                                       \-> paid (refund failed)
--         \-> cancelled (unpaid)
-- Every cancellation returns the stock.
CREATE TABLE IF NOT EXISTS orders (
    id            BIGSERIAL PRIMARY KEY,
    user_id       BIGINT      NOT NULL REFERENCES users (id),
    status        TEXT        NOT NULL,
    total_kopecks BIGINT      NOT NULL CHECK (total_kopecks >= 0),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    paid_at       TIMESTAMPTZ,
    cancelled_at  TIMESTAMPTZ
);

-- Delivery and refunds. Idempotent ALTERs upgrade databases from earlier versions.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ;
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
ALTER TABLE orders ADD CONSTRAINT orders_status_check CHECK (status IN (
    'awaiting_payment', 'payment_processing', 'paid', 'refund_processing', 'delivered', 'cancelled'));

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
--   card:   synchronous charge -> succeeded | declined | error
--   paypal: pending (waiting for buyer approval on PayPal) -> succeeded | declined | cancelled
CREATE TABLE IF NOT EXISTS payments (
    id                  BIGSERIAL PRIMARY KEY,
    order_id            BIGINT      NOT NULL REFERENCES orders (id),
    amount_kopecks      BIGINT      NOT NULL CHECK (amount_kopecks >= 0),
    status              TEXT        NOT NULL,
    provider_payment_id TEXT,
    card_last4          CHAR(4),
    failure_reason      TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Payment methods (card, PayPal). Written as idempotent ALTERs so databases
-- created by the card-only version are upgraded in place.
ALTER TABLE payments ADD COLUMN IF NOT EXISTS method TEXT NOT NULL DEFAULT 'card';
ALTER TABLE payments ADD COLUMN IF NOT EXISTS provider_capture_id TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS approve_url TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE payments ALTER COLUMN card_last4 DROP NOT NULL;

ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_status_check;
ALTER TABLE payments ADD CONSTRAINT payments_status_check
    CHECK (status IN ('pending', 'succeeded', 'declined', 'error', 'cancelled'));
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_method_check;
ALTER TABLE payments ADD CONSTRAINT payments_method_check
    CHECK (method IN ('card', 'paypal'));
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_method_details_check;
ALTER TABLE payments ADD CONSTRAINT payments_method_details_check
    CHECK ((method = 'card') = (card_last4 IS NOT NULL));

CREATE INDEX IF NOT EXISTS payments_order_id_idx ON payments (order_id);
-- An order can be successfully paid only once.
CREATE UNIQUE INDEX IF NOT EXISTS payments_one_success_per_order
    ON payments (order_id) WHERE status = 'succeeded';
-- At most one unfinished (PayPal) payment per order.
CREATE UNIQUE INDEX IF NOT EXISTS payments_one_pending_per_order
    ON payments (order_id) WHERE status = 'pending';
CREATE UNIQUE INDEX IF NOT EXISTS payments_provider_payment_id_uq
    ON payments (method, provider_payment_id) WHERE provider_payment_id IS NOT NULL;

-- Refund attempts for a successful payment, made through the provider that took the money.
-- A 'pending' row is written before the provider call, so a crash leaves a visible trace.
CREATE TABLE IF NOT EXISTS refunds (
    id                 BIGSERIAL PRIMARY KEY,
    order_id           BIGINT      NOT NULL REFERENCES orders (id),
    payment_id         BIGINT      NOT NULL REFERENCES payments (id),
    amount_kopecks     BIGINT      NOT NULL CHECK (amount_kopecks > 0),
    status             TEXT        NOT NULL CHECK (status IN ('pending', 'succeeded', 'failed')),
    provider_refund_id TEXT,
    failure_reason     TEXT,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS refunds_order_id_idx ON refunds (order_id);
-- A payment is refunded (in full) at most once.
CREATE UNIQUE INDEX IF NOT EXISTS refunds_one_success_per_payment
    ON refunds (payment_id) WHERE status = 'succeeded';
CREATE UNIQUE INDEX IF NOT EXISTS refunds_one_pending_per_payment
    ON refunds (payment_id) WHERE status = 'pending';

-- Transactional outbox for customer notifications: rows are written in the same
-- transaction as the business change and sent afterwards by the dispatcher.
CREATE TABLE IF NOT EXISTS notifications (
    id         BIGSERIAL PRIMARY KEY,
    user_id    BIGINT      NOT NULL REFERENCES users (id),
    channel    TEXT        NOT NULL DEFAULT 'email' CHECK (channel IN ('email')),
    recipient  TEXT        NOT NULL,
    subject    TEXT        NOT NULL,
    body       TEXT        NOT NULL,
    status     TEXT        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
    attempts   INTEGER     NOT NULL DEFAULT 0,
    last_error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    sent_at    TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS notifications_pending_idx ON notifications (id) WHERE status = 'pending';
