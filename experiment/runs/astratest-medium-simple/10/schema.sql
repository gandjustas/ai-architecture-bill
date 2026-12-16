CREATE TABLE IF NOT EXISTS users (
  id serial PRIMARY KEY,
  email text UNIQUE NOT NULL,
  password_hash text NOT NULL,
  role text NOT NULL DEFAULT 'buyer'
);
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check,
  ADD CONSTRAINT users_role_check CHECK (role IN ('buyer','manager','support','admin'));
CREATE TABLE IF NOT EXISTS sessions (
  token_hash text PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '7 days'
);
CREATE TABLE IF NOT EXISTS products (
  id serial PRIMARY KEY,
  name text NOT NULL,
  price integer NOT NULL CHECK (price >= 0),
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
CREATE TABLE IF NOT EXISTS order_items (
  order_id integer REFERENCES orders(id),
  product_id integer REFERENCES products(id),
  name text NOT NULL,
  price integer NOT NULL CHECK (price >= 0),
  quantity integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (order_id, product_id)
);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_method text CHECK (payment_method IN ('card','paypal'));
UPDATE orders SET payment_method='card' WHERE status='paid' AND payment_method IS NULL;
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check,
  ADD CONSTRAINT orders_status_check CHECK (status IN ('pending','paid','cancelled','delivered'));
CREATE TABLE IF NOT EXISTS refunds (
  order_id integer PRIMARY KEY REFERENCES orders(id),
  provider text NOT NULL CHECK (provider IN ('card','paypal')),
  amount bigint NOT NULL CHECK (amount >= 0),
  reference text NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS notifications (
  order_id integer PRIMARY KEY REFERENCES orders(id),
  message text NOT NULL
);
ALTER TABLE products ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB','USD','EUR'));
ALTER TABLE orders ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB','USD','EUR'));
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB','USD','EUR'));
ALTER TABLE orders ADD COLUMN IF NOT EXISTS assembly_started boolean NOT NULL DEFAULT false;
UPDATE orders SET assembly_started=true WHERE status='delivered' AND NOT assembly_started;
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS reason text;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS promo_code text;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS total bigint CHECK (total >= 0);
UPDATE orders o SET total = (SELECT sum(i.price::bigint*i.quantity) FROM order_items i WHERE i.order_id=o.id)
WHERE o.total IS NULL;
ALTER TABLE orders ALTER COLUMN total SET NOT NULL;
CREATE TABLE IF NOT EXISTS payments (
  id serial PRIMARY KEY,
  order_id integer NOT NULL REFERENCES orders(id),
  method text NOT NULL CHECK (method IN ('card','paypal')),
  amount bigint NOT NULL CHECK (amount >= 0)
);
CREATE INDEX IF NOT EXISTS payments_order_id_idx ON payments(order_id);
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='refunds'::regclass
                 AND attname='payment_id' AND NOT attisdropped) THEN
    INSERT INTO payments(order_id,method,amount)
      SELECT id,payment_method,total FROM orders WHERE payment_method IS NOT NULL;
    ALTER TABLE refunds ADD COLUMN payment_id integer REFERENCES payments(id);
    UPDATE refunds r SET payment_id=p.id FROM payments p WHERE p.order_id=r.order_id;
    ALTER TABLE refunds DROP CONSTRAINT refunds_pkey, ADD PRIMARY KEY(payment_id);
  END IF;
END $$;
ALTER TABLE users ADD COLUMN IF NOT EXISTS region text CHECK (btrim(region) <> '');
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_address jsonb;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_region text
  GENERATED ALWAYS AS (delivery_address->>'region') STORED;
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS returned_quantity integer NOT NULL DEFAULT 0
  CHECK (returned_quantity BETWEEN 0 AND quantity);
UPDATE order_items i SET returned_quantity=quantity FROM orders o
  WHERE o.id=i.order_id AND o.status='cancelled' AND i.returned_quantity<>i.quantity;
ALTER TABLE refunds DROP CONSTRAINT IF EXISTS refunds_pkey;
CREATE INDEX IF NOT EXISTS refunds_payment_idx ON refunds(payment_id);
CREATE TABLE IF NOT EXISTS item_returns (
  id uuid PRIMARY KEY,
  order_id integer NOT NULL REFERENCES orders(id),
  items jsonb NOT NULL,
  amount bigint NOT NULL CHECK (amount >= 0),
  reason text NOT NULL
);
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS return_id uuid REFERENCES item_returns(id);
