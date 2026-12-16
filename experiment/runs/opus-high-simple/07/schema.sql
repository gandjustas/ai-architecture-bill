CREATE TABLE users (
  id            SERIAL PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'customer' CHECK (role IN ('customer', 'manager', 'support', 'admin'))
);

CREATE TABLE sessions (
  token      TEXT PRIMARY KEY,
  user_id    INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE products (
  id          SERIAL PRIMARY KEY,
  name        TEXT NOT NULL,
  price_kopecks INT NOT NULL CHECK (price_kopecks >= 0), -- в минимальных единицах валюты (копейки, центы)
  currency    TEXT NOT NULL CHECK (currency IN ('RUB', 'USD', 'EUR')),
  stock       INT NOT NULL CHECK (stock >= 0)
);

CREATE TABLE cart_items (
  user_id    INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id INT NOT NULL REFERENCES products(id),
  quantity   INT NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (user_id, product_id)
);

CREATE TABLE orders (
  id            SERIAL PRIMARY KEY,
  user_id       INT NOT NULL REFERENCES users(id),
  status        TEXT NOT NULL CHECK (status IN ('pending', 'paid', 'delivered', 'cancelled')),
  subtotal_kopecks BIGINT NOT NULL,  -- сумма «цена × количество»
  discount_kopecks BIGINT NOT NULL DEFAULT 0,
  total_kopecks BIGINT NOT NULL,     -- к оплате, после скидки
  promo_code    TEXT,
  currency      TEXT NOT NULL CHECK (currency IN ('RUB', 'USD', 'EUR')),
  payment_method  TEXT CHECK (payment_method IN ('card', 'paypal')),
  paypal_order_id TEXT,
  payment_id    TEXT,
  refund_id     TEXT,
  cancel_reason TEXT,
  assembly_started_at TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE order_items (
  order_id      INT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id    INT NOT NULL REFERENCES products(id),
  quantity      INT NOT NULL CHECK (quantity > 0),
  price_kopecks INT NOT NULL,
  PRIMARY KEY (order_id, product_id)
);
