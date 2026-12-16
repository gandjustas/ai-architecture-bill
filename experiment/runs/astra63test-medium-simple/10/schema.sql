CREATE TABLE IF NOT EXISTS users (
  id serial PRIMARY KEY,
  email text UNIQUE NOT NULL,
  password_hash text NOT NULL,
  role text NOT NULL DEFAULT 'buyer'
);

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check,
  ADD CONSTRAINT users_role_check CHECK (role IN ('buyer', 'admin', 'manager', 'support'));

CREATE TABLE IF NOT EXISTS sessions (
  token text PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '7 days'
);

CREATE TABLE IF NOT EXISTS products (
  id serial PRIMARY KEY,
  name text NOT NULL,
  price integer NOT NULL CHECK (price > 0),
  stock integer NOT NULL CHECK (stock >= 0)
);

CREATE TABLE IF NOT EXISTS cart (
  user_id integer REFERENCES users(id),
  product_id integer REFERENCES products(id),
  quantity integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (user_id, product_id)
);

CREATE TABLE IF NOT EXISTS orders (
  id serial PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id),
  status text NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check,
  ADD CONSTRAINT orders_status_check CHECK (status IN ('pending','paid','cancelled','delivered'));
ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_method text
  CHECK (payment_method IN ('card', 'paypal'));
CREATE TABLE IF NOT EXISTS payments (
  id serial PRIMARY KEY,
  order_id integer NOT NULL REFERENCES orders(id),
  provider text NOT NULL CHECK (provider IN ('card','paypal')),
  amount bigint NOT NULL CHECK (amount > 0)
);
CREATE INDEX IF NOT EXISTS payments_order_id_idx ON payments(order_id);

CREATE TABLE IF NOT EXISTS refunds (
  order_id integer NOT NULL REFERENCES orders(id),
  provider text NOT NULL CHECK (provider IN ('card','paypal')),
  provider_ref text UNIQUE NOT NULL,
  amount bigint NOT NULL CHECK (amount > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS notifications (
  order_id integer NOT NULL REFERENCES orders(id),
  user_id integer NOT NULL REFERENCES users(id),
  message text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS order_items (
  order_id integer REFERENCES orders(id),
  product_id integer REFERENCES products(id),
  name text NOT NULL,
  price integer NOT NULL CHECK (price > 0),
  quantity integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (order_id, product_id)
);

ALTER TABLE products ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'RUB'
  CHECK (currency IN ('RUB','USD','EUR'));
ALTER TABLE orders ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'RUB'
  CHECK (currency IN ('RUB','USD','EUR'));
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'RUB'
  CHECK (currency IN ('RUB','USD','EUR'));

ALTER TABLE orders ADD COLUMN IF NOT EXISTS assembly_started boolean NOT NULL DEFAULT false;
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS reason text;

ALTER TABLE orders ADD COLUMN IF NOT EXISTS promo_code text,
  ADD COLUMN IF NOT EXISTS subtotal bigint,
  ADD COLUMN IF NOT EXISTS discount bigint NOT NULL DEFAULT 0;

-- Сохраняем исходную стоимость ранее оформленных заказов.
UPDATE orders o SET subtotal = (
  SELECT sum(price::bigint * quantity) FROM order_items WHERE order_id = o.id
) WHERE subtotal IS NULL;

ALTER TABLE orders ALTER COLUMN subtotal SET NOT NULL,
  ADD COLUMN IF NOT EXISTS total bigint GENERATED ALWAYS AS (subtotal - discount) STORED
    CHECK (discount BETWEEN 0 AND subtotal / 2);

-- Перенос прежних полных платежей, в том числе уже возвращённых.
INSERT INTO payments(order_id, provider, amount)
SELECT id, coalesce(payment_method, 'card'), total FROM orders o
WHERE (status IN ('paid','delivered') OR payment_method IS NOT NULL)
  AND NOT EXISTS (SELECT FROM payments WHERE order_id = o.id);

ALTER TABLE refunds DROP CONSTRAINT IF EXISTS refunds_pkey,
  ADD COLUMN IF NOT EXISTS payment_id integer REFERENCES payments(id);
UPDATE refunds r SET payment_id = p.id
FROM payments p WHERE r.order_id = p.order_id AND r.payment_id IS NULL;
ALTER TABLE refunds ALTER COLUMN payment_id SET NOT NULL;
ALTER TABLE refunds DROP CONSTRAINT IF EXISTS refunds_payment_id_key;
CREATE INDEX IF NOT EXISTS refunds_payment_idx ON refunds(payment_id);
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS returned_quantity integer NOT NULL DEFAULT 0
  CHECK (returned_quantity BETWEEN 0 AND quantity);
UPDATE order_items SET returned_quantity = quantity
WHERE returned_quantity < quantity AND order_id IN (SELECT id FROM orders WHERE status = 'cancelled');
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_pkey;

CREATE OR REPLACE VIEW payment_balances AS
SELECT p.*, coalesce((SELECT sum(amount) FROM refunds WHERE payment_id = p.id), 0)::bigint AS refunded
FROM payments p;

ALTER TABLE users ADD COLUMN IF NOT EXISTS region text;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_address jsonb;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_region text
  GENERATED ALWAYS AS (delivery_address ->> 'region') STORED;
