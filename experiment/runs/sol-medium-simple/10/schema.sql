BEGIN;

CREATE TABLE users (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    email text NOT NULL UNIQUE,
    password_hash text NOT NULL,
    role text NOT NULL DEFAULT 'customer' CHECK (role IN ('customer', 'manager', 'admin', 'support')),
    region text CHECK (btrim(region) <> '')
);

CREATE TABLE sessions (
    token_hash text PRIMARY KEY,
    user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
);

CREATE TABLE products (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name text NOT NULL,
    price_kopecks integer NOT NULL CHECK (price_kopecks >= 0),
    currency text NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR')),
    stock bigint NOT NULL CHECK (stock >= 0)
);

CREATE TABLE cart_items (
    user_id integer NOT NULL REFERENCES users(id),
    product_id integer NOT NULL REFERENCES products(id),
    quantity integer NOT NULL CHECK (quantity > 0),
    PRIMARY KEY (user_id, product_id)
);

CREATE TABLE orders (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id integer NOT NULL REFERENCES users(id),
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'delivered', 'cancelled')),
    created_at timestamptz NOT NULL DEFAULT now(),
    currency text NOT NULL CHECK (currency IN ('RUB', 'USD', 'EUR')),
    assembly_started boolean NOT NULL DEFAULT false,
    promo_code text CHECK (promo_code = 'SALE20'),
    discount_kopecks numeric NOT NULL DEFAULT 0 CHECK (discount_kopecks >= 0),
    delivery_region text CHECK (btrim(delivery_region) <> ''),
    delivery_address text CHECK (btrim(delivery_address) <> ''),
    CONSTRAINT orders_delivery_address_check CHECK ((delivery_region IS NULL) = (delivery_address IS NULL))
);

CREATE INDEX orders_user_id_idx ON orders(user_id);

CREATE TABLE order_items (
    order_id integer NOT NULL REFERENCES orders(id),
    product_id integer NOT NULL REFERENCES products(id),
    name text NOT NULL,
    price_kopecks integer NOT NULL CHECK (price_kopecks >= 0),
    quantity integer NOT NULL CHECK (quantity > 0),
    returned_quantity integer NOT NULL DEFAULT 0 CHECK (returned_quantity BETWEEN 0 AND quantity),
    PRIMARY KEY (order_id, product_id)
);

CREATE TABLE payments (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    order_id integer NOT NULL REFERENCES orders(id),
    method text CHECK (method IN ('card', 'paypal')),
    provider_reference text UNIQUE,
    amount_kopecks numeric NOT NULL CHECK (amount_kopecks >= 0),
    CHECK ((method IS NULL) = (provider_reference IS NULL))
);

CREATE INDEX payments_order_id_idx ON payments(order_id);

CREATE TABLE refunds (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    payment_id integer NOT NULL REFERENCES payments(id),
    provider_reference text NOT NULL,
    amount_kopecks numeric NOT NULL CHECK (amount_kopecks >= 0),
    reason text,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX refunds_payment_id_idx ON refunds(payment_id);

CREATE TABLE notifications (
    order_id integer PRIMARY KEY REFERENCES orders(id),
    user_id integer NOT NULL REFERENCES users(id),
    message text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

COMMIT;
