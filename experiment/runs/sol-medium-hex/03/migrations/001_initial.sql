BEGIN;

CREATE TABLE users (
    id uuid PRIMARY KEY,
    email text NOT NULL UNIQUE,
    password_hash text NOT NULL,
    role text NOT NULL CHECK (role IN ('buyer', 'admin'))
);

CREATE TABLE user_sessions (
    token_hash text PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
);

CREATE TABLE products (
    id uuid PRIMARY KEY,
    name text NOT NULL,
    price_kopecks bigint NOT NULL CHECK (price_kopecks BETWEEN 0 AND 9007199254740991),
    stock integer NOT NULL CHECK (stock >= 0)
);

CREATE TABLE carts (
    buyer_id uuid PRIMARY KEY REFERENCES users (id)
);

CREATE TABLE cart_items (
    buyer_id uuid NOT NULL REFERENCES carts (buyer_id),
    product_id uuid NOT NULL REFERENCES products (id),
    quantity integer NOT NULL CHECK (quantity > 0),
    PRIMARY KEY (buyer_id, product_id)
);

CREATE TABLE orders (
    id uuid PRIMARY KEY,
    buyer_id uuid NOT NULL REFERENCES users (id),
    status text NOT NULL CHECK (status IN ('pending', 'paid', 'cancelled')),
    total_kopecks bigint NOT NULL CHECK (total_kopecks BETWEEN 0 AND 9007199254740991),
    created_at timestamptz NOT NULL,
    payment_reference text UNIQUE,
    CHECK ((status = 'paid') = (payment_reference IS NOT NULL))
);

CREATE INDEX orders_buyer_created_idx ON orders (buyer_id, created_at DESC, id DESC);

CREATE TABLE order_items (
    order_id uuid NOT NULL REFERENCES orders (id),
    product_id uuid NOT NULL REFERENCES products (id),
    name text NOT NULL,
    unit_price_kopecks bigint NOT NULL CHECK (unit_price_kopecks BETWEEN 0 AND 9007199254740991),
    quantity integer NOT NULL CHECK (quantity > 0),
    PRIMARY KEY (order_id, product_id)
);

COMMIT;
