-- Schema for the shop order service. Idempotent: safe to run repeatedly, and
-- upgrades databases created by earlier versions in place (see "Upgrades" below).
--
-- Money: integer amounts in minor units of their currency (kopecks for RUB,
-- cents for USD/EUR) plus an ISO 4217 code. Supported currencies: RUB, USD, EUR.
-- An order has exactly one currency; its payments and refunds use the same one.

-- Delivery regions (ISO 3166-2 codes). Staff users belong to a region and work only
-- with orders delivered to it; an order's region comes from its delivery address.
CREATE TABLE IF NOT EXISTS regions (
    code TEXT PRIMARY KEY CHECK (code ~ '^[A-Z]{2}-[A-Z0-9]{1,3}$'),
    name TEXT NOT NULL
);

INSERT INTO regions (code, name) VALUES
    ('RU-MOW', 'Москва'),
    ('RU-MOS', 'Московская область'),
    ('RU-SPE', 'Санкт-Петербург'),
    ('RU-LEN', 'Ленинградская область'),
    ('RU-SVE', 'Свердловская область'),
    ('RU-NVS', 'Новосибирская область'),
    ('RU-TA',  'Республика Татарстан'),
    ('RU-KDA', 'Краснодарский край')
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS users (
    id            BIGSERIAL PRIMARY KEY,
    email         TEXT        NOT NULL UNIQUE CHECK (email = lower(email)),
    password_hash TEXT        NOT NULL,
    role          TEXT        NOT NULL DEFAULT 'customer',
    -- Staff (manager, support, admin) see only orders of this region; NULL = none.
    -- For a customer it is informational only.
    region        TEXT        REFERENCES regions (code),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS products (
    id          BIGSERIAL PRIMARY KEY,
    name        TEXT        NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
    description TEXT        NOT NULL DEFAULT '',
    price_minor BIGINT      NOT NULL CHECK (price_minor >= 0),
    currency    TEXT        NOT NULL,
    stock       INTEGER     NOT NULL CHECK (stock >= 0),
    is_active   BOOLEAN     NOT NULL DEFAULT TRUE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cart_items (
    user_id    BIGINT      NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    product_id BIGINT      NOT NULL REFERENCES products (id),
    quantity   INTEGER     NOT NULL CHECK (quantity > 0),
    added_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, product_id)
);

-- Order lifecycle (payment status):
--   awaiting_payment -> payment_processing -> paid -> delivered (final)
--         |                  \-> awaiting_payment (declined, or a partial payment succeeded)
--         |                                  paid -> refund_processing -> cancelled (all refunded)
--         |                                                       \-> paid (refund failed)
--         \-> cancelled (nothing paid yet)
-- An order may be paid in parts, by several payments and methods. paid_minor is the
-- sum of its successful payments; the order becomes `paid` exactly when it reaches
-- total_minor and can never exceed it (no overpayment). A partly paid order stays in
-- awaiting_payment; cancelling it refunds every successful payment, like a paid one.
-- Assembly is a separate, one-way flag (assembly_started_at): it can be set while the
-- order is unpaid or paid. Once set, the order can no longer be cancelled, and it is
-- required for delivery. Every cancellation returns the stock and records a reason.
CREATE TABLE IF NOT EXISTS orders (
    id                  BIGSERIAL PRIMARY KEY,
    user_id             BIGINT      NOT NULL REFERENCES users (id),
    status              TEXT        NOT NULL,
    currency            TEXT        NOT NULL,
    -- Pricing (see src/pricing.ts): total = subtotal - discount; total is what is paid and refunded.
    subtotal_minor      BIGINT      NOT NULL CHECK (subtotal_minor >= 0),
    discount_minor      BIGINT      NOT NULL DEFAULT 0,
    discount_type       TEXT,
    discount_percent    INTEGER     NOT NULL DEFAULT 0,
    promo_code          TEXT,
    total_minor         BIGINT      NOT NULL CHECK (total_minor >= 0),
    -- Sum of successful payments (gross: refunds do not decrease it).
    paid_minor          BIGINT      NOT NULL DEFAULT 0,
    -- Delivery address given at checkout; its region decides which staff see the order.
    -- delivery_address holds the rest of the address (city, line, postal code, recipient).
    delivery_region     TEXT        REFERENCES regions (code),
    delivery_address    JSONB,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    paid_at             TIMESTAMPTZ,
    assembly_started_at TIMESTAMPTZ,
    delivered_at        TIMESTAMPTZ,
    cancelled_at        TIMESTAMPTZ,
    cancelled_by        BIGINT      REFERENCES users (id),
    cancellation_reason TEXT
);

-- Name and price are snapshotted at checkout so later catalog edits do not change past orders.
-- Unit prices are in the order's currency.
CREATE TABLE IF NOT EXISTS order_items (
    order_id         BIGINT  NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
    product_id       BIGINT  NOT NULL REFERENCES products (id),
    product_name     TEXT    NOT NULL,
    unit_price_minor BIGINT  NOT NULL CHECK (unit_price_minor >= 0),
    quantity         INTEGER NOT NULL CHECK (quantity > 0),
    -- Units returned by item returns (reserved while a return is in progress).
    returned_quantity INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (order_id, product_id)
);

-- One row per payment attempt. Full card numbers are never stored.
--   card:   synchronous charge -> succeeded | declined | error
--   paypal: pending (waiting for buyer approval on PayPal) -> succeeded | declined | cancelled
CREATE TABLE IF NOT EXISTS payments (
    id                  BIGSERIAL PRIMARY KEY,
    order_id            BIGINT      NOT NULL REFERENCES orders (id),
    method              TEXT        NOT NULL,
    currency            TEXT        NOT NULL,
    amount_minor        BIGINT      NOT NULL CHECK (amount_minor >= 0),
    status              TEXT        NOT NULL,
    provider_payment_id TEXT,
    provider_capture_id TEXT,
    approve_url         TEXT,
    card_last4          CHAR(4),
    failure_reason      TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Item returns: a manager or admin refunds part of an order's items without cancelling it.
--   pending -> succeeded (all refunds done, items back in stock)
--           -> failed (no refund went through; nothing changed)
--           -> partially_refunded (some refunds went through; retry completes it)
-- amount_minor is the items' value with the order's discount applied.
CREATE TABLE IF NOT EXISTS order_returns (
    id           BIGSERIAL PRIMARY KEY,
    order_id     BIGINT      NOT NULL REFERENCES orders (id),
    status       TEXT        NOT NULL CHECK (status IN ('pending', 'succeeded', 'failed', 'partially_refunded')),
    currency     TEXT        NOT NULL CHECK (currency IN ('RUB', 'USD', 'EUR')),
    amount_minor BIGINT      NOT NULL CHECK (amount_minor >= 0),
    reason       TEXT        NOT NULL,
    created_by   BIGINT      NOT NULL REFERENCES users (id),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    completed_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS order_return_items (
    return_id   BIGINT  NOT NULL REFERENCES order_returns (id) ON DELETE CASCADE,
    product_id  BIGINT  NOT NULL REFERENCES products (id),
    quantity    INTEGER NOT NULL CHECK (quantity > 0),
    -- unit price x quantity, before the discount
    value_minor BIGINT  NOT NULL CHECK (value_minor >= 0),
    PRIMARY KEY (return_id, product_id)
);

-- Refund attempts for a successful payment, made through the provider that took the money,
-- in the payment's currency. A 'pending' row is written before the provider call.
-- A payment may be refunded in several parts (item returns, then a cancellation refunds
-- the rest); succeeded + pending refunds of a payment never exceed its amount.
-- return_id: the item return the refund belongs to; NULL for a cancellation refund.
CREATE TABLE IF NOT EXISTS refunds (
    id                 BIGSERIAL PRIMARY KEY,
    order_id           BIGINT      NOT NULL REFERENCES orders (id),
    payment_id         BIGINT      NOT NULL REFERENCES payments (id),
    return_id          BIGINT      REFERENCES order_returns (id),
    idempotency_key    TEXT,
    currency           TEXT        NOT NULL,
    amount_minor       BIGINT      NOT NULL CHECK (amount_minor > 0),
    status             TEXT        NOT NULL CHECK (status IN ('pending', 'succeeded', 'failed')),
    -- Cancellation reason given by whoever cancelled the order; also sent to the provider.
    reason             TEXT,
    provider_refund_id TEXT,
    failure_reason     TEXT,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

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

-- ======================================================================
-- Upgrades from earlier versions (no-ops on a fresh database)
-- ======================================================================

-- RUB-only versions named money columns *_kopecks; they are now *_minor.
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN
        SELECT * FROM (VALUES
            ('products',    'price_kopecks',      'price_minor'),
            ('orders',      'total_kopecks',      'total_minor'),
            ('order_items', 'unit_price_kopecks', 'unit_price_minor'),
            ('payments',    'amount_kopecks',     'amount_minor'),
            ('refunds',     'amount_kopecks',     'amount_minor')
        ) AS t (tbl, old_name, new_name)
    LOOP
        IF EXISTS (
            SELECT 1 FROM information_schema.columns
             WHERE table_schema = current_schema()
               AND table_name = r.tbl
               AND column_name = r.old_name
        ) THEN
            EXECUTE format('ALTER TABLE %I RENAME COLUMN %I TO %I', r.tbl, r.old_name, r.new_name);
        END IF;
    END LOOP;
END $$;

-- Existing rows predate multi-currency and were all in RUB. The default only
-- backfills them; new rows must state their currency explicitly.
ALTER TABLE products ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB';
ALTER TABLE products ALTER COLUMN currency DROP DEFAULT;
ALTER TABLE orders   ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB';
ALTER TABLE orders   ALTER COLUMN currency DROP DEFAULT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB';
ALTER TABLE payments ALTER COLUMN currency DROP DEFAULT;
ALTER TABLE refunds  ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB';
ALTER TABLE refunds  ALTER COLUMN currency DROP DEFAULT;

-- Card-only versions had no method/PayPal columns.
ALTER TABLE payments ADD COLUMN IF NOT EXISTS method TEXT NOT NULL DEFAULT 'card';
ALTER TABLE payments ALTER COLUMN method DROP DEFAULT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS provider_capture_id TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS approve_url TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE payments ALTER COLUMN card_last4 DROP NOT NULL;

-- Versions without delivery.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ;

-- Versions without the assembly stage and cancellation reasons. Orders cancelled
-- earlier keep NULL reason/cancelled_by.
ALTER TABLE orders  ADD COLUMN IF NOT EXISTS assembly_started_at TIMESTAMPTZ;
ALTER TABLE orders  ADD COLUMN IF NOT EXISTS cancelled_by BIGINT REFERENCES users (id);
ALTER TABLE orders  ADD COLUMN IF NOT EXISTS cancellation_reason TEXT;
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS reason TEXT;

-- Versions without discounts: existing orders had no discount, so subtotal = total.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS subtotal_minor BIGINT;
UPDATE orders SET subtotal_minor = total_minor WHERE subtotal_minor IS NULL;
ALTER TABLE orders ALTER COLUMN subtotal_minor SET NOT NULL;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_minor BIGINT NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_type TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_percent INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS promo_code TEXT;

-- Versions with a single full payment per order: paid_minor is backfilled from the
-- successful payments, once, when the column is added.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
         WHERE table_schema = current_schema()
           AND table_name = 'orders'
           AND column_name = 'paid_minor'
    ) THEN
        ALTER TABLE orders ADD COLUMN paid_minor BIGINT NOT NULL DEFAULT 0;
        UPDATE orders o
           SET paid_minor = s.paid
          FROM (SELECT order_id, sum(amount_minor) AS paid
                  FROM payments
                 WHERE status = 'succeeded'
                 GROUP BY order_id) s
         WHERE s.order_id = o.id;
    END IF;
END $$;
-- An order may now have several successful payments.
DROP INDEX IF EXISTS payments_one_success_per_order;

-- Versions without regions. Existing users get no region (staff must be assigned one,
-- e.g. by re-running create-admin); existing orders have no delivery address/region
-- and stay visible to their buyers only.
ALTER TABLE users  ADD COLUMN IF NOT EXISTS region TEXT REFERENCES regions (code);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_region TEXT REFERENCES regions (code);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_address JSONB;

-- Versions without item returns and partial refunds. Old refunds were full cancellation
-- refunds keyed by "refund-payment-<payment id>".
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS returned_quantity INTEGER NOT NULL DEFAULT 0;
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS return_id BIGINT REFERENCES order_returns (id);
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS idempotency_key TEXT;
UPDATE refunds SET idempotency_key = 'refund-payment-' || payment_id WHERE idempotency_key IS NULL;
DROP INDEX IF EXISTS refunds_one_success_per_payment;

-- ======================================================================
-- Constraints (dropped and re-added so their current definition always wins)
-- ======================================================================

-- Roles; what each role may do is defined in src/permissions.ts.
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('customer', 'manager', 'support', 'admin'));

ALTER TABLE products DROP CONSTRAINT IF EXISTS products_currency_check;
ALTER TABLE products ADD CONSTRAINT products_currency_check CHECK (currency IN ('RUB', 'USD', 'EUR'));

ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_currency_check;
ALTER TABLE orders ADD CONSTRAINT orders_currency_check CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
ALTER TABLE orders ADD CONSTRAINT orders_status_check CHECK (status IN (
    'awaiting_payment', 'payment_processing', 'paid', 'refund_processing', 'delivered', 'cancelled'));
-- Discount invariants: total = subtotal - discount, discount at most 50% of subtotal,
-- type set exactly when there is a discount.
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_discount_check;
ALTER TABLE orders ADD CONSTRAINT orders_discount_check CHECK (
    discount_minor >= 0
    AND discount_minor * 2 <= subtotal_minor
    AND total_minor = subtotal_minor - discount_minor
    AND discount_percent BETWEEN 0 AND 50
    AND (discount_type IS NULL) = (discount_minor = 0)
    AND (discount_type IS NULL OR discount_type IN ('volume', 'promo')));
-- Payments: never more than the total (no overpayment); paid/delivered means fully paid.
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_paid_check;
ALTER TABLE orders ADD CONSTRAINT orders_paid_check CHECK (
    paid_minor BETWEEN 0 AND total_minor
    AND (status NOT IN ('paid', 'delivered') OR paid_minor = total_minor));
-- Every new order has a delivery address with a region. NOT VALID: orders placed before
-- delivery addresses existed are not re-checked.
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_delivery_check;
ALTER TABLE orders ADD CONSTRAINT orders_delivery_check
    CHECK (delivery_region IS NOT NULL AND jsonb_typeof(delivery_address) = 'object') NOT VALID;
-- Delivery implies assembly. NOT VALID: orders delivered before the assembly stage
-- existed are not re-checked; every new or updated row is.
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_delivered_assembled_check;
ALTER TABLE orders ADD CONSTRAINT orders_delivered_assembled_check
    CHECK (status <> 'delivered' OR assembly_started_at IS NOT NULL) NOT VALID;

ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_currency_check;
ALTER TABLE payments ADD CONSTRAINT payments_currency_check CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_status_check;
ALTER TABLE payments ADD CONSTRAINT payments_status_check
    CHECK (status IN ('pending', 'succeeded', 'declined', 'error', 'cancelled'));
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_method_check;
ALTER TABLE payments ADD CONSTRAINT payments_method_check CHECK (method IN ('card', 'paypal'));
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_method_details_check;
ALTER TABLE payments ADD CONSTRAINT payments_method_details_check
    CHECK ((method = 'card') = (card_last4 IS NOT NULL));

ALTER TABLE order_items DROP CONSTRAINT IF EXISTS order_items_returned_check;
ALTER TABLE order_items ADD CONSTRAINT order_items_returned_check
    CHECK (returned_quantity BETWEEN 0 AND quantity);

ALTER TABLE refunds DROP CONSTRAINT IF EXISTS refunds_currency_check;
ALTER TABLE refunds ADD CONSTRAINT refunds_currency_check CHECK (currency IN ('RUB', 'USD', 'EUR'));

-- ======================================================================
-- Indexes
-- ======================================================================

CREATE INDEX IF NOT EXISTS orders_user_id_idx ON orders (user_id, id DESC);
CREATE INDEX IF NOT EXISTS orders_status_idx ON orders (status);
CREATE INDEX IF NOT EXISTS orders_delivery_region_idx ON orders (delivery_region, id DESC);
CREATE INDEX IF NOT EXISTS users_region_idx ON users (region);

CREATE INDEX IF NOT EXISTS payments_order_id_idx ON payments (order_id);
-- Several successful payments per order are allowed (partial payments); their sum is
-- bounded by orders_paid_check. At most one unfinished (PayPal) payment per order.
CREATE UNIQUE INDEX IF NOT EXISTS payments_one_pending_per_order
    ON payments (order_id) WHERE status = 'pending';
CREATE UNIQUE INDEX IF NOT EXISTS payments_provider_payment_id_uq
    ON payments (method, provider_payment_id) WHERE provider_payment_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS refunds_order_id_idx ON refunds (order_id);
CREATE INDEX IF NOT EXISTS refunds_payment_id_idx ON refunds (payment_id);
CREATE INDEX IF NOT EXISTS refunds_return_id_idx ON refunds (return_id) WHERE return_id IS NOT NULL;
-- A payment may be refunded in parts, but one refund at a time.
CREATE UNIQUE INDEX IF NOT EXISTS refunds_one_pending_per_payment
    ON refunds (payment_id) WHERE status = 'pending';
-- A successful refund's idempotency key is never reused (keys of failed attempts are).
CREATE UNIQUE INDEX IF NOT EXISTS refunds_succeeded_key_uq
    ON refunds (idempotency_key) WHERE status = 'succeeded' AND idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS order_returns_order_id_idx ON order_returns (order_id);
-- At most one unfinished item return per order.
CREATE UNIQUE INDEX IF NOT EXISTS order_returns_one_open_per_order
    ON order_returns (order_id) WHERE status IN ('pending', 'partially_refunded');

CREATE INDEX IF NOT EXISTS notifications_pending_idx ON notifications (id) WHERE status = 'pending';
