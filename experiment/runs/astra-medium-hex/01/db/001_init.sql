BEGIN;
CREATE TABLE users (
  id uuid PRIMARY KEY, email text UNIQUE NOT NULL, password_hash text NOT NULL,
  role text NOT NULL DEFAULT 'buyer' CHECK (role IN ('buyer','admin'))
);
CREATE TABLE sessions (
  token_hash text PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id), expires_at timestamptz NOT NULL
);
CREATE TABLE products (
  id uuid PRIMARY KEY, name text NOT NULL, price_kopecks integer NOT NULL CHECK (price_kopecks >= 0),
  stock integer NOT NULL CHECK (stock >= 0)
);
CREATE TABLE carts (buyer_id uuid PRIMARY KEY REFERENCES users(id));
CREATE TABLE cart_items (
  buyer_id uuid NOT NULL REFERENCES carts(buyer_id), product_id uuid NOT NULL REFERENCES products(id),
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 100000), PRIMARY KEY (buyer_id, product_id)
);
CREATE TABLE orders (
  id uuid PRIMARY KEY, buyer_id uuid NOT NULL REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL CHECK (status IN ('pending','paid','cancelled'))
);
CREATE INDEX orders_buyer_date ON orders(buyer_id, created_at DESC);
CREATE TABLE order_items (
  order_id uuid NOT NULL REFERENCES orders(id), product_id uuid NOT NULL REFERENCES products(id),
  name text NOT NULL, price_kopecks integer NOT NULL CHECK (price_kopecks >= 0),
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 100000), PRIMARY KEY (order_id, product_id)
);
CREATE TABLE payments (
  order_id uuid PRIMARY KEY REFERENCES orders(id), reference uuid UNIQUE NOT NULL,
  amount_kopecks bigint NOT NULL CHECK (amount_kopecks BETWEEN 0 AND 9007199254740991)
);
INSERT INTO products VALUES
 ('00000000-0000-4000-8000-000000000001','Кружка',49900,50),
 ('00000000-0000-4000-8000-000000000002','Блокнот',12900,100);
COMMIT;
