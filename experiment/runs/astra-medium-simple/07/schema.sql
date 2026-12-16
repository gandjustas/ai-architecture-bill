BEGIN;

CREATE TABLE users (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  role text NOT NULL DEFAULT 'customer' CHECK (role IN ('customer', 'manager', 'admin', 'support'))
);

CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id),
  expires_at timestamptz NOT NULL
);

CREATE TABLE products (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name text NOT NULL,
  price_kopecks integer NOT NULL CHECK (price_kopecks >= 0),
  currency text NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR')),
  stock integer NOT NULL CHECK (stock >= 0)
);

CREATE TABLE cart_items (
  user_id integer REFERENCES users(id),
  product_id integer REFERENCES products(id),
  quantity integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (user_id, product_id)
);

CREATE TABLE orders (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id),
  status text NOT NULL DEFAULT 'unpaid' CHECK (status IN ('unpaid', 'paid', 'delivered', 'cancelled')),
  payment_method text CHECK (payment_method IN ('card', 'paypal')),
  assembly_started boolean NOT NULL DEFAULT false,
  promo_code text,
  subtotal_kopecks numeric(38,0) NOT NULL CHECK (subtotal_kopecks >= 0),
  discount_kopecks numeric(38,0) NOT NULL CHECK (discount_kopecks >= 0 AND discount_kopecks * 2 <= subtotal_kopecks),
  total_kopecks numeric(38,0) GENERATED ALWAYS AS (subtotal_kopecks - discount_kopecks) STORED,
  currency text NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE order_items (
  order_id integer REFERENCES orders(id),
  product_id integer REFERENCES products(id),
  name text NOT NULL,
  price_kopecks integer NOT NULL CHECK (price_kopecks >= 0),
  quantity integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (order_id, product_id)
);

CREATE TABLE refunds (
  order_id integer PRIMARY KEY REFERENCES orders(id),
  provider text NOT NULL CHECK (provider IN ('card', 'paypal')),
  provider_ref text NOT NULL UNIQUE,
  reason text NOT NULL CHECK (btrim(reason) <> ''),
  currency text NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR')),
  amount_kopecks numeric NOT NULL CHECK (amount_kopecks >= 0 AND amount_kopecks = trunc(amount_kopecks))
);

-- Почтовый ящик заглушки: одно уведомление об отмене на заказ.
CREATE TABLE cancellation_notifications (
  order_id integer PRIMARY KEY REFERENCES orders(id),
  recipient text NOT NULL,
  message text NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO products (name, price_kopecks, stock) VALUES
  ('Блокнот', 24900, 50),
  ('Ручка', 6500, 100),
  ('Папка', 12900, 30);

INSERT INTO products (name, price_kopecks, currency, stock) VALUES
  ('Пенал', 550, 'USD', 15),
  ('Планер', 790, 'EUR', 20);

COMMIT;
