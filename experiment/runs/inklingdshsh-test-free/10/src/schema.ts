import { pool } from './db.js';

export async function migrate(): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      name TEXT,
      role TEXT NOT NULL DEFAULT 'buyer' CHECK (role IN ('buyer', 'admin', 'manager', 'support')),
      region TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS products (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      price_kopecks INTEGER NOT NULL CHECK (price_kopecks >= 0),
      stock INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
      currency TEXT NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS cart_items (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (user_id, product_id)
    );

    CREATE TABLE IF NOT EXISTS orders (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id),
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'delivered', 'cancelled')),
      total_kopecks INTEGER NOT NULL CHECK (total_kopecks >= 0),
      subtotal_kopecks INTEGER NOT NULL DEFAULT 0,
      discount_kopecks INTEGER NOT NULL DEFAULT 0,
      discount_percent INTEGER NOT NULL DEFAULT 0,
      coupon_code TEXT,
      currency TEXT NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR')),
      assembly_started BOOLEAN NOT NULL DEFAULT FALSE,
      delivery_address TEXT,
      delivery_region TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      paid_at TIMESTAMPTZ
    );

    CREATE TABLE IF NOT EXISTS order_items (
      id SERIAL PRIMARY KEY,
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id),
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      price_kopecks INTEGER NOT NULL CHECK (price_kopecks >= 0)
    );

    CREATE TABLE IF NOT EXISTS payments (
      id SERIAL PRIMARY KEY,
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'captured',
      card_last4 TEXT,
      provider_order_id TEXT,
      method TEXT NOT NULL DEFAULT 'card',
      currency TEXT NOT NULL DEFAULT 'RUB',
      amount_kopecks INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    -- Миграция для баз, созданных до добавления PayPal:
    ALTER TABLE payments ADD COLUMN IF NOT EXISTS method TEXT NOT NULL DEFAULT 'card';
    ALTER TABLE payments ADD COLUMN IF NOT EXISTS provider_order_id TEXT;

    -- Миграция для баз, созданных до многоплатежности:
    ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_order_id_key;
    ALTER TABLE payments ADD COLUMN IF NOT EXISTS amount_kopecks INTEGER;
    UPDATE payments SET amount_kopecks = (SELECT total_kopecks FROM orders WHERE id = payments.order_id) WHERE amount_kopecks IS NULL;
    ALTER TABLE payments ALTER COLUMN amount_kopecks SET NOT NULL;
    ALTER TABLE payments ALTER COLUMN amount_kopecks SET DEFAULT 0;

    CREATE TABLE IF NOT EXISTS refund_items (
      id SERIAL PRIMARY KEY,
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id),
      quantity INTEGER NOT NULL CHECK (quantity > 0)
    );

    CREATE TABLE IF NOT EXISTS refunds (
      id SERIAL PRIMARY KEY,
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      method TEXT NOT NULL CHECK (method IN ('card', 'paypal')),
      status TEXT NOT NULL DEFAULT 'completed',
      amount_kopecks INTEGER NOT NULL CHECK (amount_kopecks >= 0),
      provider_refund_id TEXT,
      currency TEXT NOT NULL DEFAULT 'RUB',
      reason TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id SERIAL PRIMARY KEY,
      order_id INTEGER REFERENCES orders(id) ON DELETE CASCADE,
      recipient_email TEXT NOT NULL,
      type TEXT NOT NULL,
      message TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    -- Миграция для баз, созданных до добавления статуса delivered:
    ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
    ALTER TABLE orders ADD CONSTRAINT orders_status_check CHECK (status IN ('pending', 'paid', 'delivered', 'cancelled'));

    -- Миграция для баз, созданных до добавления ролей manager/support:
    ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
    ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('buyer', 'admin', 'manager', 'support'));

    -- Миграция для баз, созданных до добавления валют:
    ALTER TABLE products ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB';
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB';
    ALTER TABLE payments ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB';
    ALTER TABLE refunds ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB';
    ALTER TABLE products DROP CONSTRAINT IF EXISTS products_currency_check;
    ALTER TABLE products ADD CONSTRAINT products_currency_check CHECK (currency IN ('RUB', 'USD', 'EUR'));
    ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_currency_check;
    ALTER TABLE orders ADD CONSTRAINT orders_currency_check CHECK (currency IN ('RUB', 'USD', 'EUR'));

    -- Миграция для баз, созданных до добавления этапа сборки и причины отмены:
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS assembly_started BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE refunds ADD COLUMN IF NOT EXISTS reason TEXT;

    -- Миграция для баз, созданных до регионов:
    ALTER TABLE users ADD COLUMN IF NOT EXISTS region TEXT;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_address TEXT;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_region TEXT;

    -- Миграция для баз, созданных до добавления скидок:
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS subtotal_kopecks INTEGER;
    UPDATE orders SET subtotal_kopecks = total_kopecks WHERE subtotal_kopecks IS NULL;
    ALTER TABLE orders ALTER COLUMN subtotal_kopecks SET NOT NULL;
    ALTER TABLE orders ALTER COLUMN subtotal_kopecks SET DEFAULT 0;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_kopecks INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_percent INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS coupon_code TEXT;

    CREATE INDEX IF NOT EXISTS idx_cart_items_user ON cart_items(user_id);
    CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id);
    CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);
    CREATE INDEX IF NOT EXISTS idx_refunds_order ON refunds(order_id);
    CREATE INDEX IF NOT EXISTS idx_notifications_order ON notifications(order_id);
  `);
}
