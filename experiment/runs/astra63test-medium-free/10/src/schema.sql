CREATE TABLE IF NOT EXISTS users (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email text UNIQUE NOT NULL,
  password_hash text NOT NULL,
  role text NOT NULL DEFAULT 'customer'
);
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='users'::regclass
                 AND conname='users_valid_role') THEN
    ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
    ALTER TABLE users ADD CONSTRAINT users_valid_role
      CHECK (role IN ('customer','admin','manager','support'));
  END IF;
END $$;
ALTER TABLE users ADD COLUMN IF NOT EXISTS region text CHECK (btrim(region) <> '');
CREATE TABLE IF NOT EXISTS sessions (
  token_hash text PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '24 hours'
);
CREATE TABLE IF NOT EXISTS products (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name text NOT NULL,
  price_kopecks integer NOT NULL CHECK (price_kopecks > 0),
  stock bigint NOT NULL CHECK (stock BETWEEN 0 AND 9007199254740991)
);
CREATE TABLE IF NOT EXISTS cart_items (
  user_id integer REFERENCES users(id),
  product_id integer REFERENCES products(id),
  quantity integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (user_id, product_id)
);
ALTER TABLE products ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'RUB'
  CHECK (currency IN ('RUB','USD','EUR'));
CREATE TABLE IF NOT EXISTS orders (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id),
  status text NOT NULL DEFAULT 'pending',
  total_kopecks bigint NOT NULL CHECK (total_kopecks BETWEEN 1 AND 9007199254740991),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS orders_by_customer ON orders(user_id,id);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_address jsonb;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_region text
  GENERATED ALWAYS AS (delivery_address->>'region') STORED;
CREATE INDEX IF NOT EXISTS orders_by_region ON orders(delivery_region,id);
-- The subtotal is the sum of the payable total and the discount.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_kopecks bigint NOT NULL DEFAULT 0
  CHECK (discount_kopecks BETWEEN 0 AND total_kopecks
         AND discount_kopecks + total_kopecks <= 9007199254740991);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS promo_code text;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS assembly_started boolean NOT NULL DEFAULT false
  CHECK (NOT assembly_started OR status <> 'cancelled');
ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancellation_reason text
  CHECK (status = 'cancelled' AND btrim(cancellation_reason) <> '' OR cancellation_reason IS NULL);
-- Order lines and refunds inherit this fixed currency, even if the catalog changes.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'RUB'
  CHECK (currency IN ('RUB','USD','EUR'));
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='orders'::regclass
                 AND conname='orders_valid_status') THEN
    ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
    ALTER TABLE orders ADD CONSTRAINT orders_valid_status
      CHECK (status IN ('pending','paid','delivered','cancelled'));
  END IF;
END $$;
CREATE TABLE IF NOT EXISTS payments (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id integer NOT NULL REFERENCES orders(id),
  method text NOT NULL CHECK (method IN ('card','paypal')),
  amount_kopecks bigint NOT NULL CHECK (amount_kopecks BETWEEN 1 AND 9007199254740991),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS payments_by_order ON payments(order_id,id);

-- Legacy gateways used the order ID as their payment reference. Preserve it.
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_attribute WHERE attrelid='orders'::regclass
             AND attname='payment_method' AND NOT attisdropped) THEN
    INSERT INTO payments(id,order_id,method,amount_kopecks) OVERRIDING SYSTEM VALUE
      SELECT id,id,coalesce(payment_method,'card'),total_kopecks
      FROM orders WHERE payment_method IS NOT NULL OR status IN ('paid','delivered');
    PERFORM setval(pg_get_serial_sequence('payments','id'),coalesce(max(id),0)::bigint + 1,false)
      FROM payments;
    ALTER TABLE refunds DROP CONSTRAINT refunds_order_id_fkey;
    ALTER TABLE refunds RENAME COLUMN order_id TO payment_id;
    ALTER TABLE refunds ADD FOREIGN KEY (payment_id) REFERENCES payments(id);
    ALTER TABLE orders DROP COLUMN payment_method;
  END IF;
END $$;
CREATE TABLE IF NOT EXISTS item_returns (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id integer NOT NULL REFERENCES orders(id),
  user_id integer NOT NULL REFERENCES users(id),
  items jsonb NOT NULL,
  reason text NOT NULL,
  amount_kopecks bigint NOT NULL CHECK (amount_kopecks >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS returns_by_order ON item_returns(order_id,id);
CREATE TABLE IF NOT EXISTS refunds (
  payment_id integer NOT NULL REFERENCES payments(id),
  provider text NOT NULL CHECK (provider IN ('card','paypal')),
  provider_ref text UNIQUE NOT NULL,
  amount_kopecks bigint NOT NULL CHECK (amount_kopecks > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Older databases used payment_id as the primary key, allowing only one refund.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='refunds'::regclass
                 AND attname='id' AND NOT attisdropped) THEN
    ALTER TABLE refunds DROP CONSTRAINT IF EXISTS refunds_pkey;
    ALTER TABLE refunds ADD COLUMN id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY;
  END IF;
END $$;
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS return_id integer REFERENCES item_returns(id);
CREATE INDEX IF NOT EXISTS refunds_by_payment ON refunds(payment_id);
CREATE OR REPLACE VIEW payment_balances AS
  SELECT p.id,p.order_id,p.method,p.amount_kopecks,
         coalesce(sum(r.amount_kopecks),0)::bigint AS refunded,
         CASE WHEN sum(r.amount_kopecks) = p.amount_kopecks THEN 'refunded'
              WHEN count(r.id) > 0 THEN 'partially_refunded'
              ELSE 'paid' END AS status
  FROM payments p LEFT JOIN refunds r ON r.payment_id=p.id GROUP BY p.id;
CREATE TABLE IF NOT EXISTS cancellation_notifications (
  order_id integer PRIMARY KEY REFERENCES orders(id),
  message text NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS order_items (
  order_id integer REFERENCES orders(id),
  product_id integer REFERENCES products(id),
  name text NOT NULL,
  price_kopecks integer NOT NULL CHECK (price_kopecks > 0),
  quantity integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (order_id, product_id)
);
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS returned_quantity integer NOT NULL DEFAULT 0
  CHECK (returned_quantity BETWEEN 0 AND quantity);
