BEGIN;

CREATE TABLE users (
    id serial PRIMARY KEY,
    email text UNIQUE NOT NULL,
    password_hash text NOT NULL,
    role text NOT NULL DEFAULT 'customer' CHECK (role IN ('customer', 'admin'))
);

CREATE TABLE sessions (
    token_hash text PRIMARY KEY,
    user_id integer NOT NULL REFERENCES users(id),
    expires_at timestamptz NOT NULL DEFAULT now() + interval '7 days'
);

CREATE TABLE products (
    id serial PRIMARY KEY,
    name text NOT NULL,
    price_kopecks integer NOT NULL CHECK (price_kopecks > 0),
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
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'delivered', 'cancelled')),
    payment_method text CHECK (payment_method IN ('card', 'paypal')),
    refund_id text UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX ON orders (user_id, id);

CREATE TABLE order_items (
    order_id integer REFERENCES orders(id),
    product_id integer REFERENCES products(id),
    quantity integer NOT NULL CHECK (quantity > 0),
    price_kopecks integer NOT NULL CHECK (price_kopecks > 0),
    PRIMARY KEY (order_id, product_id)
);

INSERT INTO products (name, price_kopecks, stock) VALUES
    ('Кружка', 45900, 20),
    ('Чайник', 189990, 5),
    ('Чай', 34950, 30);

COMMIT;
