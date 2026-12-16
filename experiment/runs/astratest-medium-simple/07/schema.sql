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
