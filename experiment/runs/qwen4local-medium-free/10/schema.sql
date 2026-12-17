-- Users: buyers and administrators
CREATE TABLE IF NOT EXISTS users (
    id            BIGSERIAL PRIMARY KEY,
    email         TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    name          TEXT NOT NULL,
    role          TEXT NOT NULL DEFAULT 'buyer' CHECK (role IN ('buyer', 'manager', 'support', 'admin')),
    region        TEXT,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Migration for databases created before the manager/support roles existed.
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check
    CHECK (role IN ('buyer', 'manager', 'support', 'admin'));
-- Migration for databases created before the region column existed.
ALTER TABLE users ADD COLUMN IF NOT EXISTS region TEXT;

-- Product catalog. Prices are stored in kopecks (integer).
CREATE TABLE IF NOT EXISTS products (
    id           BIGSERIAL PRIMARY KEY,
    title        TEXT NOT NULL,
    description  TEXT,
    price_cents  BIGINT NOT NULL CHECK (price_cents >= 0),
    currency     TEXT NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR')),
    stock        INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Migration for databases created before the currency column existed.
ALTER TABLE products ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB';
DO $$ BEGIN
    ALTER TABLE products ADD CONSTRAINT products_currency_check
    CHECK (currency IN ('RUB', 'USD', 'EUR'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Shopping cart (one row per user+product)
CREATE TABLE IF NOT EXISTS cart_items (
    id         BIGSERIAL PRIMARY KEY,
    user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    product_id BIGINT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    quantity   INTEGER NOT NULL CHECK (quantity > 0),
    UNIQUE (user_id, product_id)
);

CREATE INDEX IF NOT EXISTS idx_cart_items_user ON cart_items(user_id);

DO $$ BEGIN
    CREATE TYPE order_status AS ENUM ('pending_payment', 'paid', 'cancelled', 'delivered');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Migration for databases created before the 'delivered' status existed
-- (requires PostgreSQL 12+).
ALTER TYPE order_status ADD VALUE IF NOT EXISTS 'delivered';

CREATE TABLE IF NOT EXISTS orders (
    id           BIGSERIAL PRIMARY KEY,
    user_id      BIGINT NOT NULL REFERENCES users(id),
    status       order_status NOT NULL DEFAULT 'pending_payment',
    total_cents  BIGINT NOT NULL CHECK (total_cents >= 0),
    base_total_cents BIGINT NOT NULL CHECK (base_total_cents >= 0),
    discount_cents   BIGINT NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
    promo_code   TEXT,
    currency     TEXT NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR')),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    paid_at      TIMESTAMPTZ,
    cancelled_at TIMESTAMPTZ,
    cancel_reason TEXT,
    delivery_region TEXT,
    delivery_address TEXT,
    delivered_at TIMESTAMPTZ,
    assembly_started BOOLEAN NOT NULL DEFAULT false,
    assembly_started_at TIMESTAMPTZ
);

-- Migration for databases created before these columns existed.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancel_reason TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS assembly_started BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS assembly_started_at TIMESTAMPTZ;

-- Migration for databases created before the discount columns existed.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS base_total_cents BIGINT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_cents BIGINT NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS promo_code TEXT;
-- For legacy orders the base total equals the final total (no discount).
UPDATE orders SET base_total_cents = total_cents WHERE base_total_cents IS NULL;
DO $$ BEGIN
    ALTER TABLE orders ADD CONSTRAINT orders_currency_check
    CHECK (currency IN ('RUB', 'USD', 'EUR'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Migration for databases created before multi-payment support:
-- payment data now lives in the payments table, one row per payment.
ALTER TABLE orders DROP COLUMN IF EXISTS payment_method;
ALTER TABLE orders DROP COLUMN IF EXISTS payment_id;
ALTER TABLE orders DROP COLUMN IF EXISTS refund_id;
ALTER TABLE orders DROP COLUMN IF EXISTS refunded_at;

-- Migration for databases created before delivery regions existed.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_region TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_address TEXT;
-- Best-effort backfill: take the delivery region from the buyer's region.
UPDATE orders o SET delivery_region = u.region
FROM users u
WHERE u.id = o.user_id AND o.delivery_region IS NULL AND u.region IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id);

-- Individual payments for an order. An order may be paid in several parts,
-- possibly via different providers. The order is considered paid when the
-- sum of succeeded payments reaches the order total.
CREATE TABLE IF NOT EXISTS payments (
    id           BIGSERIAL PRIMARY KEY,
    order_id     BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    method       TEXT NOT NULL CHECK (method IN ('card', 'paypal')),
    amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
    currency     TEXT NOT NULL CHECK (currency IN ('RUB', 'USD', 'EUR')),
    status       TEXT NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending', 'succeeded', 'failed', 'refunded')),
    provider_id  TEXT,
    refund_id    TEXT,
    refunded_at  TIMESTAMPTZ,
    refunded_cents BIGINT NOT NULL DEFAULT 0 CHECK (refunded_cents >= 0),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_payments_order ON payments(order_id);

-- Migration for databases created before the refunded_cents column existed.
ALTER TABLE payments ADD COLUMN IF NOT EXISTS refunded_cents BIGINT NOT NULL DEFAULT 0;

-- Partial (and full) refunds: one order may have several refunds.
CREATE TABLE IF NOT EXISTS refunds (
    id           BIGSERIAL PRIMARY KEY,
    order_id     BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
    currency     TEXT NOT NULL CHECK (currency IN ('RUB', 'USD', 'EUR')),
    reason       TEXT,
    status       TEXT NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending', 'succeeded', 'failed')),
    created_by   BIGINT REFERENCES users(id),
    -- Distribution of the refund across payments:
    -- [{ paymentId, method, amountCents }, ...]
    allocations  JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_refunds_order ON refunds(order_id);

-- Order items covered by a refund (with quantities).
CREATE TABLE IF NOT EXISTS refund_items (
    id             BIGSERIAL PRIMARY KEY,
    refund_id      BIGINT NOT NULL REFERENCES refunds(id) ON DELETE CASCADE,
    order_item_id  BIGINT NOT NULL REFERENCES order_items(id) ON DELETE CASCADE,
    quantity       INTEGER NOT NULL CHECK (quantity > 0)
);

CREATE INDEX IF NOT EXISTS idx_refund_items_refund ON refund_items(refund_id);
CREATE INDEX IF NOT EXISTS idx_refund_items_order_item ON refund_items(order_item_id);

-- Order line items (snapshot of product data at the moment of purchase)
CREATE TABLE IF NOT EXISTS order_items (
    id               BIGSERIAL PRIMARY KEY,
    order_id         BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    product_id       BIGINT REFERENCES products(id),
    title            TEXT NOT NULL,
    unit_price_cents BIGINT NOT NULL CHECK (unit_price_cents >= 0),
    quantity         INTEGER NOT NULL CHECK (quantity > 0)
);

CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);