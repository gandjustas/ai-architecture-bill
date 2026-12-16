BEGIN;

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE CHECK (email = lower(email)),
  password_hash text NOT NULL,
  role text NOT NULL DEFAULT 'customer' CHECK (role IN ('customer', 'manager', 'admin', 'support'))
);

CREATE TABLE sessions (
  token_hash bytea PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_expiration ON sessions (expires_at);

CREATE TABLE products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  currency text NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB','USD','EUR')),
  price_kopecks integer NOT NULL CHECK (price_kopecks > 0),
  stock bigint NOT NULL CHECK (stock BETWEEN 0 AND 9007199254740991)
);

CREATE TABLE cart_items (
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES products,
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 10000),
  PRIMARY KEY (user_id, product_id)
);

CREATE TABLE orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users,
  currency text NOT NULL CHECK (currency IN ('RUB','USD','EUR')),
  status text NOT NULL DEFAULT 'pending',
  assembly_started boolean NOT NULL DEFAULT false,
  cancellation_reason text,
  CONSTRAINT orders_assembly_state CHECK (NOT assembly_started OR status <> 'cancelled'),
  CONSTRAINT orders_cancellation_reason CHECK (
    (status = 'cancelled') = (cancellation_reason IS NOT NULL)
    AND length(trim(cancellation_reason)) BETWEEN 1 AND 500
  ),
  subtotal_kopecks bigint NOT NULL CHECK (subtotal_kopecks BETWEEN 1 AND 9007199254740991),
  discount_kopecks bigint NOT NULL CHECK (discount_kopecks BETWEEN 0 AND subtotal_kopecks / 2),
  promo_code text CHECK (promo_code = 'SALE20'),
  total_kopecks bigint NOT NULL CHECK (total_kopecks BETWEEN 1 AND 9007199254740991),
  CONSTRAINT orders_total_after_discount CHECK (total_kopecks = subtotal_kopecks - discount_kopecks),
  created_at timestamptz NOT NULL DEFAULT now(),
  payment_method text CHECK (payment_method IN ('card', 'paypal')),
  payment_id text UNIQUE,
  refund_id text UNIQUE,
  refunded_at timestamptz,
  CONSTRAINT orders_status_check CHECK (status IN ('pending','paid','cancelled','delivered')),
  CONSTRAINT orders_payment_pair CHECK ((payment_method IS NULL) = (payment_id IS NULL)),
  CONSTRAINT orders_refund_pair CHECK ((refund_id IS NULL) = (refunded_at IS NULL)),
  CONSTRAINT orders_payment_state CHECK (
    (status = 'pending' AND payment_id IS NULL AND refund_id IS NULL)
    OR (status IN ('paid','delivered') AND payment_id IS NOT NULL AND refund_id IS NULL)
    OR (status = 'cancelled' AND (payment_id IS NULL) = (refund_id IS NULL))
  )
);
CREATE INDEX orders_owner ON orders (user_id, created_at DESC, id DESC);
CREATE INDEX orders_recent ON orders (created_at DESC, id DESC);
CREATE INDEX orders_payments ON orders (created_at DESC, id DESC) WHERE payment_id IS NOT NULL;

CREATE TABLE order_items (
  order_id uuid NOT NULL REFERENCES orders,
  product_id uuid NOT NULL REFERENCES products,
  name text NOT NULL,
  price_kopecks integer NOT NULL CHECK (price_kopecks > 0),
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 10000),
  PRIMARY KEY (order_id, product_id)
);

COMMIT;
