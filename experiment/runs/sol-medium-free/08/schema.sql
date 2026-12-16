BEGIN;

CREATE TABLE users (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email text NOT NULL UNIQUE CHECK (email = lower(email)),
    password_hash text NOT NULL,
    role text NOT NULL DEFAULT 'customer'
        CONSTRAINT users_role_check CHECK (role IN ('customer', 'manager', 'admin', 'support'))
);

CREATE TABLE sessions (
    token_hash text PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
);

CREATE INDEX sessions_expires_at_idx ON sessions (expires_at);

CREATE TABLE products (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
    price_minor integer NOT NULL CHECK (price_minor >= 0),
    currency text NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR')),
    stock bigint NOT NULL CHECK (stock >= 0),
    reserved bigint NOT NULL DEFAULT 0 CHECK (reserved >= 0),
    CONSTRAINT product_inventory_limit CHECK (stock + reserved <= 9007199254740991)
);

CREATE TABLE cart_items (
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    product_id uuid NOT NULL REFERENCES products(id),
    quantity integer NOT NULL CHECK (quantity > 0),
    PRIMARY KEY (user_id, product_id)
);

CREATE TABLE orders (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id),
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'delivered', 'cancelled')),
    subtotal_minor bigint NOT NULL CHECK (subtotal_minor BETWEEN 0 AND 9007199254740991),
    discount_minor bigint NOT NULL DEFAULT 0,
    total_minor bigint NOT NULL CHECK (total_minor BETWEEN 0 AND 9007199254740991),
    promo_code text CHECK (promo_code = 'SALE20'),
    currency text NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR')),
    created_at timestamptz NOT NULL DEFAULT now(),
    paid_at timestamptz,
    assembly_started_at timestamptz,
    delivered_at timestamptz,
    cancelled_at timestamptz,
    CONSTRAINT order_discount_check CHECK (
        discount_minor BETWEEN 0 AND subtotal_minor / 2
        AND total_minor = subtotal_minor - discount_minor
    ),
    CONSTRAINT order_payment_state_check CHECK (
        (status <> 'pending' OR paid_at IS NULL)
        AND (status NOT IN ('paid', 'delivered') OR paid_at IS NOT NULL)
    ),
    CONSTRAINT order_delivery_state_check CHECK ((status = 'delivered') = (delivered_at IS NOT NULL)),
    CONSTRAINT order_assembly_state_check CHECK (status <> 'cancelled' OR assembly_started_at IS NULL),
    CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL))
);

CREATE INDEX orders_user_created_idx ON orders (user_id, created_at DESC, id DESC);
CREATE INDEX orders_created_idx ON orders (created_at DESC, id DESC);

CREATE TABLE order_items (
    order_id uuid NOT NULL REFERENCES orders(id),
    product_id uuid NOT NULL REFERENCES products(id),
    product_name text NOT NULL,
    unit_price_minor integer NOT NULL CHECK (unit_price_minor >= 0),
    quantity integer NOT NULL CHECK (quantity > 0),
    PRIMARY KEY (order_id, product_id)
);

CREATE TABLE payments (
    id uuid PRIMARY KEY,
    order_id uuid NOT NULL REFERENCES orders(id),
    method text NOT NULL CHECK (method IN ('card', 'paypal')),
    provider_payment_id text NOT NULL UNIQUE,
    amount_minor bigint NOT NULL CHECK (amount_minor BETWEEN 0 AND 9007199254740991),
    paid_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    idempotency_key text,
    UNIQUE (order_id, idempotency_key)
);

CREATE INDEX payments_order_paid_at_idx ON payments (order_id, paid_at DESC, id DESC);
CREATE INDEX payments_paid_at_idx ON payments (paid_at DESC, id DESC);

CREATE TABLE refunds (
    payment_id uuid PRIMARY KEY REFERENCES payments(id),
    provider_refund_id text NOT NULL UNIQUE,
    amount_minor bigint NOT NULL CHECK (amount_minor BETWEEN 0 AND 9007199254740991),
    reason text,
    created_at timestamptz NOT NULL DEFAULT statement_timestamp()
);

CREATE TABLE cancellation_notifications (
    order_id uuid PRIMARY KEY REFERENCES orders(id),
    message text NOT NULL,
    reason text,
    sent_at timestamptz NOT NULL DEFAULT statement_timestamp()
);

COMMIT;
