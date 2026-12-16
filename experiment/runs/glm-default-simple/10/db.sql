-- Схема магазина. Выполнить на пустой базе: psql -d shop -f db.sql

CREATE TABLE users (
  id            SERIAL PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'customer' CHECK (role IN ('customer', 'manager', 'support', 'admin')),
  region        TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE products (
  id            SERIAL PRIMARY KEY,
  name          TEXT NOT NULL,
  price_kopecks INTEGER NOT NULL CHECK (price_kopecks >= 0), -- минимальные единицы валюты: копейки для RUB, центы для USD/EUR
  currency      TEXT NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR')),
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
  picking_started_at TIMESTAMPTZ, -- момент начала сборки; NULL, пока сборка не начата (после начала отменить нельзя)
  currency      TEXT NOT NULL CHECK (currency IN ('RUB', 'USD', 'EUR')),
  delivery_address   TEXT NOT NULL,
  delivery_region    TEXT NOT NULL, -- регион, который менеджер/админ и поддержка считают «своим»
  total_kopecks INTEGER NOT NULL,
  discount_kopecks INTEGER NOT NULL DEFAULT 0, -- скидка заказа, для расчёта частичных возвратов
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE order_items (
  order_id     INTEGER NOT NULL REFERENCES orders(id),
  product_id   INTEGER NOT NULL REFERENCES products(id),
  qty          INTEGER NOT NULL,
  price_kopecks INTEGER NOT NULL, -- цена на момент покупки
  refunded_qty  INTEGER NOT NULL DEFAULT 0, -- сколько из qty уже возвращено
  PRIMARY KEY (order_id, product_id)
);

-- платежи по заказу: можно платить частями и разными способами;
-- заказ считается оплаченным, когда сумма успешных платежей не меньше суммы заказа
CREATE TABLE payments (
  id             SERIAL PRIMARY KEY,
  order_id       INTEGER NOT NULL REFERENCES orders(id),
  provider       TEXT NOT NULL CHECK (provider IN ('card', 'paypal')),
  amount_kopecks INTEGER NOT NULL CHECK (amount_kopecks > 0),
  status         TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'succeeded', 'refunded')),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- возвраты денег за оплаченные и затем отменённые заказы
CREATE TABLE refunds (
  id             SERIAL PRIMARY KEY,
  order_id       INTEGER NOT NULL REFERENCES orders(id),
  payment_id     INTEGER NOT NULL REFERENCES payments(id), -- из какого платежа вернули деньги
  provider       TEXT NOT NULL CHECK (provider IN ('card', 'paypal')),
  amount_kopecks INTEGER NOT NULL CHECK (amount_kopecks > 0),
  reason         TEXT NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- примеры товаров (цена — минимальные единицы валюты)
INSERT INTO products (name, price_kopecks, currency, stock) VALUES
  ('Чайник электрический', 259900, 'RUB', 10),
  ('Кружка керамическая', 49900, 'RUB', 50),
  ('Кофе зерновой, 1 кг', 1899, 'USD', 20),
  ('Термос', 2999, 'EUR', 15);
