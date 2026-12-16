CREATE TABLE users (
  id serial PRIMARY KEY,
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  role text NOT NULL DEFAULT 'buyer' CHECK (role IN ('buyer', 'admin', 'manager', 'support'))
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
  payment_method text CHECK (payment_method IN ('card', 'paypal')),
  refund_id text,
  assembly_started boolean NOT NULL DEFAULT false,
  cancel_reason text,
  total_kopecks int NOT NULL,
  discount_kopecks int NOT NULL DEFAULT 0,
  promo_code text,
  currency text NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE order_items (
  id serial PRIMARY KEY,
  order_id int NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id int NOT NULL REFERENCES products(id),
  price_kopecks int NOT NULL,
  quantity int NOT NULL
);
