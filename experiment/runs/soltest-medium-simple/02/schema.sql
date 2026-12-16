CREATE TABLE IF NOT EXISTS users (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email text UNIQUE NOT NULL,
  password_hash text NOT NULL,
  role text NOT NULL DEFAULT 'customer' CHECK (role IN ('customer', 'admin'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash text PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '7 days'
);

CREATE TABLE IF NOT EXISTS products (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name text NOT NULL,
  price_kopecks integer NOT NULL CHECK (price_kopecks >= 0),
  stock integer NOT NULL CHECK (stock >= 0)
);

CREATE TABLE IF NOT EXISTS cart_items (
  user_id integer NOT NULL REFERENCES users(id),
  product_id integer NOT NULL REFERENCES products(id),
  quantity integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (user_id, product_id)
);

CREATE TABLE IF NOT EXISTS orders (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id),
  status text NOT NULL DEFAULT 'pending'
    CONSTRAINT orders_status_valid CHECK (status IN ('pending', 'paid', 'cancelled', 'delivered')),
  total_kopecks bigint NOT NULL CHECK (total_kopecks BETWEEN 0 AND 9007199254740991),
  created_at timestamptz NOT NULL DEFAULT now()
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conrelid = 'orders'::regclass AND conname = 'orders_status_valid'
  ) THEN
    ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check,
      ADD CONSTRAINT orders_status_valid CHECK (status IN ('pending', 'paid', 'cancelled', 'delivered'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS orders_user_id_id_idx ON orders (user_id, id);

CREATE TABLE IF NOT EXISTS paypal_orders (
  order_id integer PRIMARY KEY REFERENCES orders(id),
  paypal_order_id text UNIQUE NOT NULL,
  amount_kopecks bigint NOT NULL CHECK (amount_kopecks BETWEEN 0 AND 9007199254740991),
  status text NOT NULL DEFAULT 'CREATED' CHECK (status IN ('CREATED', 'APPROVED', 'COMPLETED'))
);

CREATE TABLE IF NOT EXISTS refunds (
  order_id integer PRIMARY KEY REFERENCES orders(id),
  provider text NOT NULL CHECK (provider IN ('card', 'paypal')),
  amount_kopecks bigint NOT NULL CHECK (amount_kopecks BETWEEN 0 AND 9007199254740991),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cancellation_notifications (
  order_id integer PRIMARY KEY REFERENCES orders(id),
  recipient text NOT NULL,
  message text NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS order_items (
  order_id integer NOT NULL REFERENCES orders(id),
  product_id integer NOT NULL REFERENCES products(id),
  name text NOT NULL,
  price_kopecks integer NOT NULL CHECK (price_kopecks >= 0),
  quantity integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (order_id, product_id)
);
