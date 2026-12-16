BEGIN;

CREATE TABLE users (
    id serial PRIMARY KEY,
    email text UNIQUE NOT NULL,
    region text NOT NULL CHECK (btrim(region) <> ''),
    password_hash text NOT NULL,
    role text NOT NULL DEFAULT 'customer' CHECK (role IN ('customer', 'manager', 'admin', 'support'))
);

CREATE TABLE sessions (
    token_hash text PRIMARY KEY,
    user_id integer NOT NULL REFERENCES users(id),
    expires_at timestamptz NOT NULL DEFAULT now() + interval '7 days'
);

CREATE TABLE products (
    id serial PRIMARY KEY,
    name text NOT NULL,
    price_minor integer NOT NULL CHECK (price_minor > 0),
    currency text NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR')),
    stock integer NOT NULL CHECK (stock >= 0)
);

CREATE TABLE cart_items (
    user_id integer REFERENCES users(id),
    product_id integer REFERENCES products(id),
    quantity integer NOT NULL CHECK (quantity > 0),
    PRIMARY KEY (user_id, product_id)
);

CREATE TABLE orders (
    id serial PRIMARY KEY,
    user_id integer NOT NULL REFERENCES users(id),
    delivery_region text NOT NULL CHECK (btrim(delivery_region) <> ''),
    delivery_address text NOT NULL CHECK (btrim(delivery_address) <> ''),
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'delivered', 'cancelled')),
    currency text NOT NULL CHECK (currency IN ('RUB', 'USD', 'EUR')),
    promo_code text,
    total_minor bigint NOT NULL CHECK (total_minor > 0),
    discount_minor bigint NOT NULL DEFAULT 0,
    CHECK (discount_minor BETWEEN 0 AND total_minor),
    paid_minor bigint NOT NULL DEFAULT 0 CHECK (paid_minor BETWEEN 0 AND total_minor),
    refunded_minor bigint NOT NULL DEFAULT 0 CHECK (refunded_minor >= 0 AND paid_minor + refunded_minor <= total_minor),
    assembly_started boolean NOT NULL DEFAULT false,
    cancellation_reason text,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX ON orders (user_id, id);

CREATE TABLE payments (
    id text PRIMARY KEY,
    order_id integer NOT NULL REFERENCES orders(id),
    payment_method text NOT NULL CHECK (payment_method IN ('card', 'paypal')),
    amount_minor bigint NOT NULL CHECK (amount_minor > 0),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX ON payments (order_id);

CREATE TABLE refunds (
    id serial PRIMARY KEY,
    order_id integer NOT NULL REFERENCES orders(id),
    reason text NOT NULL,
    amount_minor bigint NOT NULL CHECK (amount_minor >= 0),
    items jsonb NOT NULL
);

CREATE TABLE payment_refunds (
    refund_id integer NOT NULL REFERENCES refunds(id),
    payment_id text NOT NULL REFERENCES payments(id),
    provider_refund_id text NOT NULL UNIQUE,
    amount_minor bigint NOT NULL CHECK (amount_minor > 0),
    PRIMARY KEY (payment_id, refund_id)
);

CREATE TABLE order_items (
    order_id integer REFERENCES orders(id),
    product_id integer REFERENCES products(id),
    quantity integer NOT NULL CHECK (quantity > 0),
    returned_quantity integer NOT NULL DEFAULT 0 CHECK (returned_quantity BETWEEN 0 AND quantity),
    price_minor integer NOT NULL CHECK (price_minor > 0),
    PRIMARY KEY (order_id, product_id)
);

INSERT INTO products (name, price_minor, currency, stock) VALUES
    ('Кружка', 45900, 'RUB', 20),
    ('Чайник', 189990, 'RUB', 5),
    ('Чай', 34950, 'RUB', 30),
    ('Термос', 2499, 'USD', 10),
    ('Кофейник', 1890, 'EUR', 8);

COMMIT;
