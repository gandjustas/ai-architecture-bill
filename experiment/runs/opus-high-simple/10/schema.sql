CREATE TABLE users (
  id            SERIAL PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'customer' CHECK (role IN ('customer', 'manager', 'support', 'admin')),
  region        TEXT  -- для менеджера, поддержки и администратора: регион, с заказами которого они работают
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
  delivery_address JSONB NOT NULL,   -- {region, city, street, ...}
  delivery_region  TEXT NOT NULL,    -- = delivery_address.region
  cancel_reason TEXT,
  assembly_started_at TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Платежи по заказу: их может быть несколько, разными способами
CREATE TABLE payments (
  id              SERIAL PRIMARY KEY,
  order_id        INT NOT NULL REFERENCES orders(id),
  method          TEXT NOT NULL CHECK (method IN ('card', 'paypal')),
  amount_kopecks  BIGINT NOT NULL CHECK (amount_kopecks > 0),
  currency        TEXT NOT NULL,
  -- pending: PayPal ждёт одобрения; succeeded: деньги получены; refunded: возвращены; cancelled: PayPal не завершён
  status          TEXT NOT NULL CHECK (status IN ('pending', 'succeeded', 'refunded', 'cancelled')),
  paypal_order_id TEXT,
  provider_id     TEXT,  -- id платежа в карточном шлюзе или id capture в PayPal
  refunded_kopecks BIGINT NOT NULL DEFAULT 0 CHECK (refunded_kopecks <= amount_kopecks),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Частичный возврат позиций без отмены заказа
CREATE TABLE returns (
  id               SERIAL PRIMARY KEY,
  order_id         INT NOT NULL REFERENCES orders(id),
  items            JSONB NOT NULL,          -- [{product_id, quantity}]
  amount_kopecks   BIGINT NOT NULL,         -- к возврату, с учётом скидки заказа
  refunded_kopecks BIGINT NOT NULL DEFAULT 0, -- сколько провайдеры реально вернули
  reason           TEXT NOT NULL,
  created_by       INT NOT NULL REFERENCES users(id),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Возвраты денег у провайдеров: по одному на платёж; от отмены (return_id NULL) или от частичного возврата
CREATE TABLE refunds (
  id                 SERIAL PRIMARY KEY,
  order_id           INT NOT NULL REFERENCES orders(id),
  return_id          INT REFERENCES returns(id),
  payment_id         INT NOT NULL REFERENCES payments(id),
  amount_kopecks     BIGINT NOT NULL CHECK (amount_kopecks > 0),
  currency           TEXT NOT NULL,
  provider_refund_id TEXT NOT NULL,
  reason             TEXT NOT NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE order_items (
  order_id      INT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id    INT NOT NULL REFERENCES products(id),
  quantity      INT NOT NULL CHECK (quantity > 0),
  returned_quantity INT NOT NULL DEFAULT 0 CHECK (returned_quantity >= 0 AND returned_quantity <= quantity),
  price_kopecks INT NOT NULL,
  PRIMARY KEY (order_id, product_id)
);
