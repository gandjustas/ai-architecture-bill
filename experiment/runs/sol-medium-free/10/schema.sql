BEGIN;

CREATE TABLE users (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email text NOT NULL UNIQUE CHECK (email = lower(email)),
    password_hash text NOT NULL,
    region text COLLATE "C" CHECK (char_length(btrim(region)) BETWEEN 1 AND 100),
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
    shipping_region text COLLATE "C" CHECK (char_length(btrim(shipping_region)) BETWEEN 1 AND 100),
    shipping_address text,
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
    CONSTRAINT order_shipping_address_check CHECK (
        (shipping_region IS NULL) = (shipping_address IS NULL)
        AND (shipping_address IS NULL OR char_length(btrim(shipping_address)) > 0)
    ),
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
CREATE INDEX orders_shipping_region_created_idx ON orders (shipping_region, created_at DESC, id DESC);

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

CREATE TABLE order_returns (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id uuid NOT NULL REFERENCES orders(id),
    amount_minor bigint NOT NULL CHECK (amount_minor BETWEEN 0 AND 9007199254740991),
    reason text,
    idempotency_key text,
    created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    UNIQUE (id, order_id),
    UNIQUE (order_id, idempotency_key)
);

CREATE TABLE order_return_items (
    return_id uuid NOT NULL,
    order_id uuid NOT NULL,
    product_id uuid NOT NULL,
    quantity integer NOT NULL CHECK (quantity > 0),
    amount_minor bigint NOT NULL CHECK (amount_minor BETWEEN 0 AND 9007199254740991),
    PRIMARY KEY (return_id, product_id),
    FOREIGN KEY (return_id, order_id) REFERENCES order_returns(id, order_id),
    FOREIGN KEY (order_id, product_id) REFERENCES order_items(order_id, product_id)
);

CREATE INDEX order_return_items_order_product_idx ON order_return_items (order_id, product_id);

CREATE TABLE refunds (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    payment_id uuid NOT NULL REFERENCES payments(id),
    return_id uuid REFERENCES order_returns(id),
    provider_refund_id text NOT NULL UNIQUE,
    amount_minor bigint NOT NULL CHECK (amount_minor BETWEEN 0 AND 9007199254740991),
    reason text,
    created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    UNIQUE (payment_id, return_id)
);

CREATE UNIQUE INDEX refunds_cancellation_payment_idx ON refunds (payment_id) WHERE return_id IS NULL;

CREATE TABLE cancellation_notifications (
    order_id uuid PRIMARY KEY REFERENCES orders(id),
    message text NOT NULL,
    reason text,
    sent_at timestamptz NOT NULL DEFAULT statement_timestamp()
);

COMMIT;
