CREATE TABLE users (
  id serial PRIMARY KEY,
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  role text NOT NULL DEFAULT 'buyer' CHECK (role IN ('buyer', 'admin', 'manager', 'support')),
  region text
);

CREATE TABLE sessions (
  token text PRIMARY KEY,
  user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE products (
  id serial PRIMARY KEY,
  name text NOT NULL,
  price_kopecks int NOT NULL CHECK (price_kopecks >= 0),
  currency text NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR')),
  stock int NOT NULL CHECK (stock >= 0)
);

CREATE TABLE cart_items (
  user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id int NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  quantity int NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (user_id, product_id)
);

CREATE TABLE orders (
  id serial PRIMARY KEY,
  user_id int NOT NULL REFERENCES users(id),
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'paid', 'cancelled', 'delivered')),
  assembly_started boolean NOT NULL DEFAULT false,
  cancel_reason text,
  total_kopecks int NOT NULL,
  discount_kopecks int NOT NULL DEFAULT 0,
  promo_code text,
  currency text NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR')),
  region text NOT NULL,
  delivery_address jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE order_items (
  id serial PRIMARY KEY,
  order_id int NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id int NOT NULL REFERENCES products(id),
  price_kopecks int NOT NULL,
  quantity int NOT NULL
);

-- Только успешные платежи; отказ шлюза ничего не записывает
CREATE TABLE payments (
  id serial PRIMARY KEY,
  order_id int NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  method text NOT NULL CHECK (method IN ('card', 'paypal')),
  amount_kopecks int NOT NULL CHECK (amount_kopecks > 0),
  refund_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);
