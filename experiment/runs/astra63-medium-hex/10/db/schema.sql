BEGIN;
CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  region text NOT NULL CHECK (length(trim(region)) BETWEEN 1 AND 100),
  email text UNIQUE NOT NULL,
  password_hash text NOT NULL,
  role text NOT NULL DEFAULT 'buyer' CHECK (role IN ('buyer','admin','manager','support'))
);
CREATE TABLE sessions (
  digest text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE TABLE products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  currency text NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB','USD','EUR')),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  price integer NOT NULL CHECK (price > 0),
  stock integer NOT NULL CHECK (stock >= 0)
);
CREATE TABLE carts (
  buyer_id uuid PRIMARY KEY REFERENCES users
);
CREATE TABLE cart_items (
  buyer_id uuid REFERENCES carts,
  product_id uuid REFERENCES products,
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 10000),
  PRIMARY KEY (buyer_id, product_id)
);
CREATE TABLE orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  delivery_address jsonb NOT NULL,
  delivery_region text GENERATED ALWAYS AS (delivery_address ->> 'region') STORED,
  CHECK (delivery_region IS NOT NULL AND length(trim(delivery_region)) BETWEEN 1 AND 100
    AND COALESCE(length(trim(delivery_address ->> 'address')), 0) BETWEEN 1 AND 500),
  assembly_started boolean NOT NULL DEFAULT false,
  cancellation_reason text CHECK (length(trim(cancellation_reason)) BETWEEN 1 AND 500),
  buyer_id uuid NOT NULL REFERENCES users,
  created_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL CHECK (status IN ('pending','paid','delivered','cancelled')),
  total bigint NOT NULL CHECK (total BETWEEN 1 AND 9007199254740991),
  subtotal bigint NOT NULL CHECK (subtotal BETWEEN 1 AND 9007199254740991),
  discount bigint NOT NULL CHECK (discount BETWEEN 0 AND subtotal / 2),
  promo_code text,
  CHECK (total = subtotal - discount),
  paid_amount bigint NOT NULL DEFAULT 0,
  refunded_amount bigint NOT NULL DEFAULT 0 CHECK (refunded_amount BETWEEN 0 AND paid_amount),
  CHECK (paid_amount BETWEEN 0 AND total),
  CHECK (status = 'cancelled' OR (status = 'pending') = (paid_amount < total)),
  currency text NOT NULL CHECK (currency IN ('RUB','USD','EUR')),
  UNIQUE (id,currency)
);
CREATE INDEX orders_by_buyer ON orders(buyer_id, created_at DESC);
CREATE INDEX orders_by_region ON orders(delivery_region, created_at DESC);
-- Read-only projection exported by orders to the payment history adapter.
CREATE VIEW order_payment_regions AS
  SELECT id AS order_id, delivery_region FROM orders WHERE delivery_region IS NOT NULL;
CREATE TABLE order_items (
  order_id uuid REFERENCES orders,
  product_id uuid REFERENCES products,
  name text NOT NULL,
  price integer NOT NULL CHECK (price > 0),
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 10000),
  returned_quantity integer NOT NULL DEFAULT 0 CHECK (returned_quantity BETWEEN 0 AND quantity),
  PRIMARY KEY (order_id, product_id)
);
CREATE TABLE order_returns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders,
  actor_id uuid NOT NULL REFERENCES users,
  items jsonb NOT NULL,
  amount bigint NOT NULL CHECK (amount >= 0),
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL,
  method text NOT NULL CHECK (method IN ('card','paypal')),
  amount bigint NOT NULL CHECK (amount > 0),
  reference text UNIQUE NOT NULL,
  paid_at timestamptz NOT NULL DEFAULT now(),
  currency text NOT NULL,
  FOREIGN KEY (order_id,currency) REFERENCES orders(id,currency),
  UNIQUE (id,currency)
);
CREATE INDEX payments_by_order ON payments(order_id);
CREATE TABLE refunds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid NOT NULL,
  amount bigint NOT NULL CHECK (amount BETWEEN 1 AND 9007199254740991),
  reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 500),
  currency text NOT NULL,
  FOREIGN KEY (payment_id,currency) REFERENCES payments(id,currency),
  reference text UNIQUE NOT NULL,
  refunded_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX refunds_by_payment ON refunds(payment_id);
COMMIT;
