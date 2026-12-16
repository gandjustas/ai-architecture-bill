CREATE TABLE users (
  id SERIAL PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'customer' CHECK (role IN ('customer', 'manager', 'support', 'admin')),
  region TEXT  -- для менеджера, поддержки и администратора определяет, какие заказы им доступны
);

CREATE TABLE sessions (
  token TEXT PRIMARY KEY,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE products (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  price INT NOT NULL CHECK (price >= 0),  -- в минимальных единицах (копейки, центы)
  currency TEXT NOT NULL CHECK (currency IN ('RUB', 'USD', 'EUR')),
  stock INT NOT NULL CHECK (stock >= 0)
);

CREATE TABLE cart_items (
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id INT NOT NULL REFERENCES products(id),
  quantity INT NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (user_id, product_id)
);

CREATE TABLE orders (
  id SERIAL PRIMARY KEY,
  user_id INT NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'created' CHECK (status IN ('created', 'paid', 'delivered', 'cancelled')),
  subtotal INT NOT NULL,  -- сумма «цена × количество», в минимальных единицах валюты заказа
  discount INT NOT NULL DEFAULT 0,
  promo_code TEXT,
  total INT NOT NULL,  -- к оплате: subtotal - discount
  currency TEXT NOT NULL CHECK (currency IN ('RUB', 'USD', 'EUR')),
  delivery_address JSONB NOT NULL,  -- { region, city, street }
  delivery_region TEXT NOT NULL,    -- регион из адреса доставки
  cancel_reason TEXT,
  assembly_started_at TIMESTAMPTZ,  -- не NULL = сборка начата
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE order_items (
  order_id INT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id INT NOT NULL REFERENCES products(id),
  quantity INT NOT NULL CHECK (quantity > 0),
  price INT NOT NULL,  -- цена за штуку на момент заказа, в минимальных единицах валюты заказа
  PRIMARY KEY (order_id, product_id)
);

-- Успешные платежи по заказу; заказ оплачен, когда SUM(amount) = orders.total.
CREATE TABLE payments (
  id SERIAL PRIMARY KEY,
  order_id INT NOT NULL REFERENCES orders(id),
  method TEXT NOT NULL CHECK (method IN ('card', 'paypal')),
  amount INT NOT NULL CHECK (amount > 0),  -- в минимальных единицах валюты заказа
  provider_payment_id TEXT NOT NULL,
  refund_id TEXT,  -- не NULL = платёж возвращён
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
