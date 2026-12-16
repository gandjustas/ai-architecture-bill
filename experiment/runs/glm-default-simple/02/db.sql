-- Схема магазина. Выполнить на пустой базе: psql -d shop -f db.sql

CREATE TABLE users (
  id            SERIAL PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'customer' CHECK (role IN ('customer', 'admin')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE products (
  id            SERIAL PRIMARY KEY,
  name          TEXT NOT NULL,
  price_kopecks INTEGER NOT NULL CHECK (price_kopecks >= 0),
  stock         INTEGER NOT NULL CHECK (stock >= 0)
);

-- корзина: по одной на каждого пользователя, отдельная таблица-корзина не нужна
CREATE TABLE cart_items (
  user_id    INTEGER NOT NULL REFERENCES users(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  qty        INTEGER NOT NULL CHECK (qty > 0),
  PRIMARY KEY (user_id, product_id)
);

CREATE TABLE orders (
  id            SERIAL PRIMARY KEY,
  user_id       INTEGER NOT NULL REFERENCES users(id),
  status        TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'paid', 'delivered', 'cancelled')),
  paid_with     TEXT CHECK (paid_with IN ('card', 'paypal')), -- способ оплаты; NULL, пока не оплачен
  total_kopecks INTEGER NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE order_items (
  order_id     INTEGER NOT NULL REFERENCES orders(id),
  product_id   INTEGER NOT NULL REFERENCES products(id),
  qty          INTEGER NOT NULL,
  price_kopecks INTEGER NOT NULL, -- цена на момент покупки
  PRIMARY KEY (order_id, product_id)
);

-- возвраты денег за оплаченные и затем отменённые заказы
CREATE TABLE refunds (
  id             SERIAL PRIMARY KEY,
  order_id       INTEGER NOT NULL REFERENCES orders(id),
  provider       TEXT NOT NULL CHECK (provider IN ('card', 'paypal')),
  amount_kopecks INTEGER NOT NULL CHECK (amount_kopecks > 0),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- примеры товаров (цены в копейках)
INSERT INTO products (name, price_kopecks, stock) VALUES
  ('Чайник электрический', 259900, 10),
  ('Кружка керамическая', 49900, 50),
  ('Кофе зерновой, 1 кг', 189900, 20);
