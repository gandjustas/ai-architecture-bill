import { Pool, PoolClient } from 'pg';

export const pool = new Pool({ connectionString: process.env.DATABASE_URL });

export async function initDb(): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'customer' CHECK (role IN ('customer','admin')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS products (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      price_kopecks BIGINT NOT NULL CHECK (price_kopecks >= 0),
      stock INTEGER NOT NULL CHECK (stock >= 0)
    );
    CREATE TABLE IF NOT EXISTS cart_items (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      PRIMARY KEY (user_id, product_id)
    );
    CREATE TABLE IF NOT EXISTS orders (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id),
      status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','paid','cancelled','delivered')),
      total_kopecks BIGINT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS order_items (
      id SERIAL PRIMARY KEY,
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id),
      name TEXT NOT NULL,
      price_kopecks BIGINT NOT NULL,
      quantity INTEGER NOT NULL CHECK (quantity > 0)
    );
    ALTER TABLE products ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB';
    ALTER TABLE products DROP CONSTRAINT IF EXISTS products_currency_check;
    ALTER TABLE products ADD CONSTRAINT products_currency_check CHECK (currency IN ('RUB','USD','EUR'));
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB';
    ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
    ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('customer','manager','support','admin'));
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS assembly_started BOOLEAN NOT NULL DEFAULT false;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancel_reason TEXT;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS subtotal_kopecks BIGINT;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_kopecks BIGINT NOT NULL DEFAULT 0;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS promo_code TEXT;
    CREATE TABLE IF NOT EXISTS payments (
      id SERIAL PRIMARY KEY,
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      method TEXT NOT NULL CHECK (method IN ('card','paypal')),
      amount_kopecks BIGINT NOT NULL CHECK (amount_kopecks > 0),
      currency TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('succeeded','failed','refunded')),
      ref TEXT,
      refund_ref TEXT,
      error TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    ALTER TABLE users ADD COLUMN IF NOT EXISTS region TEXT;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_region TEXT;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_address TEXT;
    ALTER TABLE order_items ADD COLUMN IF NOT EXISTS returned_quantity INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE payments ADD COLUMN IF NOT EXISTS refunded_kopecks BIGINT NOT NULL DEFAULT 0;
    UPDATE payments SET refunded_kopecks = amount_kopecks WHERE status = 'refunded' AND refunded_kopecks = 0;
    CREATE TABLE IF NOT EXISTS refunds (
      id SERIAL PRIMARY KEY,
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      amount_kopecks BIGINT NOT NULL CHECK (amount_kopecks >= 0),
      currency TEXT NOT NULL,
      reason TEXT NOT NULL,
      items JSONB NOT NULL,
      allocations JSONB NOT NULL DEFAULT '[]',
      status TEXT NOT NULL CHECK (status IN ('completed','failed')),
      error TEXT,
      created_by INTEGER REFERENCES users(id),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_method TEXT;
    INSERT INTO payments(order_id, method, amount_kopecks, currency, status, ref, refund_ref)
      SELECT id, payment_method, total_kopecks, currency, CASE WHEN refund_ref IS NULL THEN 'succeeded' ELSE 'refunded' END, payment_ref, refund_ref
      FROM orders o WHERE payment_method IS NOT NULL AND total_kopecks > 0
      AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.order_id = o.id);
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_ref TEXT;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS refund_ref TEXT;
    ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
    ALTER TABLE orders ADD CONSTRAINT orders_status_check CHECK (status IN ('new','paid','cancelled','delivered'));
  `);
}

export async function tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const r = await fn(c);
    await c.query('COMMIT');
    return r;
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}
