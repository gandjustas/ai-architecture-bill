import { Pool, PoolClient } from "pg";

export const pool = new Pool({ connectionString: process.env.DATABASE_URL });

export async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('buyer', 'admin'))
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id INT NOT NULL REFERENCES users(id)
    );
    CREATE TABLE IF NOT EXISTS products (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      price INT NOT NULL CHECK (price >= 0),
      stock INT NOT NULL CHECK (stock >= 0)
    );
    CREATE TABLE IF NOT EXISTS cart_items (
      user_id INT NOT NULL REFERENCES users(id),
      product_id INT NOT NULL REFERENCES products(id),
      quantity INT NOT NULL CHECK (quantity > 0),
      PRIMARY KEY (user_id, product_id)
    );
    CREATE TABLE IF NOT EXISTS orders (
      id SERIAL PRIMARY KEY,
      user_id INT NOT NULL REFERENCES users(id),
      status TEXT NOT NULL CHECK (status IN ('new', 'paid', 'cancelled')),
      total INT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    ALTER TABLE orders DROP COLUMN IF EXISTS payment_method;
    ALTER TABLE orders DROP COLUMN IF EXISTS payment_ref;
    ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
    ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('buyer', 'manager', 'support', 'admin'));
    ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
    ALTER TABLE orders ADD CONSTRAINT orders_status_check
      CHECK (status IN ('new', 'paid', 'delivered', 'cancelled'));
    ALTER TABLE products ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR'));
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR'));
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS assembly_started BOOLEAN NOT NULL DEFAULT false;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancel_reason TEXT;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS subtotal INT;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount INT NOT NULL DEFAULT 0;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS promo_code TEXT;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS region TEXT;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_region TEXT;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_address JSONB;
    CREATE TABLE IF NOT EXISTS refunds (
      id SERIAL PRIMARY KEY,
      order_id INT NOT NULL UNIQUE REFERENCES orders(id),
      amount INT NOT NULL,
      method TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS payments (
      id SERIAL PRIMARY KEY,
      order_id INT NOT NULL REFERENCES orders(id),
      amount INT NOT NULL CHECK (amount > 0),
      currency TEXT NOT NULL,
      method TEXT NOT NULL,
      ref TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('succeeded', 'refunded')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    ALTER TABLE payments ADD COLUMN IF NOT EXISTS refunded_amount INT NOT NULL DEFAULT 0;
    ALTER TABLE refunds DROP CONSTRAINT IF EXISTS refunds_order_id_key;
    ALTER TABLE refunds ADD COLUMN IF NOT EXISTS payment_id INT REFERENCES payments(id);
    ALTER TABLE refunds ADD COLUMN IF NOT EXISTS reason TEXT;
    ALTER TABLE refunds ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB';
    CREATE TABLE IF NOT EXISTS notifications (
      id SERIAL PRIMARY KEY,
      user_id INT NOT NULL REFERENCES users(id),
      text TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS order_items (
      order_id INT NOT NULL REFERENCES orders(id),
      product_id INT NOT NULL REFERENCES products(id),
      quantity INT NOT NULL,
      price INT NOT NULL,
      PRIMARY KEY (order_id, product_id)
    );
    ALTER TABLE order_items ADD COLUMN IF NOT EXISTS returned_quantity INT NOT NULL DEFAULT 0;
  `);
}

export async function inTransaction<T>(fn: (db: PoolClient) => Promise<T>): Promise<T> {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const result = await fn(db);
    await db.query("COMMIT");
    return result;
  } catch (e) {
    await db.query("ROLLBACK");
    throw e;
  } finally {
    db.release();
  }
}
