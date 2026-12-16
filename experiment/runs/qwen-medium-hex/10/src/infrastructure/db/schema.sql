CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY,
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  role text NOT NULL CHECK (role IN ('buyer', 'admin', 'manager', 'support')),
  region text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS products (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  price_kopecks bigint NOT NULL CHECK (price_kopecks >= 0),
  currency text NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR')),
  stock integer NOT NULL CHECK (stock >= 0)
);

CREATE TABLE IF NOT EXISTS cart_items (
  user_id uuid NOT NULL REFERENCES users (id),
  product_id uuid NOT NULL REFERENCES products (id),
  quantity integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (user_id, product_id)
);

CREATE TABLE IF NOT EXISTS orders (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users (id),
  delivery_region text NOT NULL DEFAULT '',
  delivery_city text NOT NULL DEFAULT '',
  delivery_street text NOT NULL DEFAULT '',
  status text NOT NULL CHECK (status IN ('pending_payment', 'paid', 'delivered', 'cancelled')),
  subtotal_kopecks bigint NOT NULL CHECK (subtotal_kopecks >= 0),
  discount_kopecks bigint NOT NULL DEFAULT 0 CHECK (discount_kopecks >= 0),
  promo_code text,
  total_kopecks bigint NOT NULL CHECK (total_kopecks >= 0),
  currency text NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR')),
  assembly_started boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS order_items (
  order_id uuid NOT NULL REFERENCES orders (id),
  product_id uuid NOT NULL,
  product_name text NOT NULL,
  price_kopecks bigint NOT NULL CHECK (price_kopecks >= 0),
  quantity integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (order_id, product_id)
);

CREATE TABLE IF NOT EXISTS order_returned_items (
  order_id uuid NOT NULL REFERENCES orders (id),
  product_id uuid NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (order_id, product_id)
);

CREATE TABLE IF NOT EXISTS payments (
  id uuid PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders (id),
  amount_kopecks bigint NOT NULL CHECK (amount_kopecks >= 0),
  currency text NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR')),
  method text NOT NULL DEFAULT 'card' CHECK (method IN ('card', 'paypal')),
  status text NOT NULL CHECK (status IN ('succeeded', 'failed')),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS method text NOT NULL DEFAULT 'card' CHECK (method IN ('card', 'paypal'));

ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS provider_reference text;

ALTER TABLE users ADD COLUMN IF NOT EXISTS region text NOT NULL DEFAULT '';

ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_region text NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_city text NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_street text NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS orders_delivery_region_idx ON orders (delivery_region);

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users
  ADD CONSTRAINT users_role_check CHECK (role IN ('buyer', 'admin', 'manager', 'support'));

ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
ALTER TABLE orders
  ADD CONSTRAINT orders_status_check
  CHECK (status IN ('pending_payment', 'paid', 'delivered', 'cancelled'));

CREATE TABLE IF NOT EXISTS refunds (
  id uuid PRIMARY KEY,
  payment_id uuid NOT NULL REFERENCES payments (id),
  amount_kopecks bigint NOT NULL CHECK (amount_kopecks >= 0),
  currency text NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR')),
  reason text NOT NULL DEFAULT '',
  status text NOT NULL CHECK (status IN ('succeeded', 'failed')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS refunds_payment_id_idx ON refunds (payment_id);

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS assembly_started boolean NOT NULL DEFAULT false;

ALTER TABLE orders ADD COLUMN IF NOT EXISTS subtotal_kopecks bigint;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_kopecks bigint NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS promo_code text;
UPDATE orders SET subtotal_kopecks = total_kopecks WHERE subtotal_kopecks IS NULL;
ALTER TABLE orders ALTER COLUMN subtotal_kopecks SET NOT NULL;

ALTER TABLE refunds
  ADD COLUMN IF NOT EXISTS reason text NOT NULL DEFAULT '';

ALTER TABLE products
  ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR'));

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR'));

ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR'));

ALTER TABLE refunds
  ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR'));

CREATE INDEX IF NOT EXISTS orders_user_id_idx ON orders (user_id);
CREATE INDEX IF NOT EXISTS payments_order_id_idx ON payments (order_id);
