CREATE TABLE users (
  id SERIAL PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  region TEXT,  -- у менеджера, администратора и поддержки определяет, заказы какого региона они видят
  role TEXT NOT NULL DEFAULT 'customer' CHECK (role IN ('customer', 'manager', 'support', 'admin'))
);

CREATE TABLE products (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  price INTEGER NOT NULL CHECK (price >= 0),  -- в минимальных единицах валюты (копейки, центы)
  currency TEXT NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR')),
  stock INTEGER NOT NULL CHECK (stock >= 0)
);

CREATE TABLE cart_items (
  user_id INTEGER NOT NULL REFERENCES users(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (user_id, product_id)
);

CREATE TABLE orders (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'paid', 'delivered', 'cancelled')),
  subtotal INTEGER NOT NULL,  -- сумма позиций до скидки
  discount INTEGER NOT NULL DEFAULT 0,
  promo_code TEXT,
  total INTEGER NOT NULL,  -- сумма после скидки (в минимальных единицах валюты заказа); её платим и возвращаем
  currency TEXT NOT NULL CHECK (currency IN ('RUB', 'USD', 'EUR')),
  delivery_region TEXT NOT NULL,  -- берётся из адреса доставки
  delivery_address TEXT NOT NULL,
  refunded BOOLEAN NOT NULL DEFAULT false,
  picking_started BOOLEAN NOT NULL DEFAULT false,  -- сборка начата: отмена уже невозможна
  cancel_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE order_items (
  order_id INTEGER NOT NULL REFERENCES orders(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  quantity INTEGER NOT NULL,
  price INTEGER NOT NULL,  -- цена на момент заказа, в копейках
  PRIMARY KEY (order_id, product_id)
);

-- Успешные платежи по заказу (частичные, разными способами); отклонённые не сохраняются
CREATE TABLE payments (
  id SERIAL PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  method TEXT NOT NULL CHECK (method IN ('card', 'paypal')),
  amount INTEGER NOT NULL CHECK (amount > 0),  -- в минимальных единицах валюты заказа
  ref TEXT NOT NULL,  -- id платежа у провайдера, нужен для возврата
  status TEXT NOT NULL DEFAULT 'succeeded' CHECK (status IN ('succeeded', 'refunded')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
