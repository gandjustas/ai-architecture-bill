import { Pool, PoolClient } from 'pg'

export async function transaction<T>(pool: Pool, action: (db: PoolClient) => Promise<T>) {
  const db = await pool.connect()
  try {
    await db.query('BEGIN')
    const result = await action(db)
    await db.query('COMMIT')
    return result
  } catch (error) {
    await db.query('ROLLBACK')
    throw error
  } finally { db.release() }
}

export async function initialize(pool: Pool) {
  await transaction(pool, async db => {
    await db.query('SELECT pg_advisory_xact_lock(194236, 1)')
    await db.query(`
      CREATE TABLE IF NOT EXISTS users (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text UNIQUE NOT NULL,
        password_hash text NOT NULL, role text NOT NULL DEFAULT 'buyer' CONSTRAINT users_allowed_role CHECK(role IN ('buyer','admin','manager','support'))
      );
      CREATE TABLE IF NOT EXISTS sessions (
        digest text PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id), expires_at timestamptz NOT NULL
      );
      CREATE TABLE IF NOT EXISTS products (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL,
        price_kopecks integer NOT NULL CHECK(price_kopecks >= 0), stock integer NOT NULL CHECK(stock >= 0)
      );
      CREATE TABLE IF NOT EXISTS cart_items (
        user_id uuid NOT NULL REFERENCES users(id), product_id uuid NOT NULL REFERENCES products(id),
        quantity integer NOT NULL CHECK(quantity > 0), PRIMARY KEY(user_id, product_id)
      );
      CREATE TABLE IF NOT EXISTS orders (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users(id),
        status text NOT NULL DEFAULT 'pending' CONSTRAINT orders_lifecycle_check CHECK(status IN ('pending','paid','cancelled','delivered')),
        items jsonb NOT NULL, total_kopecks bigint NOT NULL CHECK(total_kopecks BETWEEN 0 AND 9007199254740991),
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS orders_user_idx ON orders(user_id);
      DO $$ BEGIN
        IF EXISTS (SELECT FROM pg_constraint WHERE conrelid='users'::regclass AND conname='users_role_check') THEN
          ALTER TABLE users DROP CONSTRAINT users_role_check;
          ALTER TABLE users ADD CONSTRAINT users_allowed_role CHECK(role IN ('buyer','admin','manager','support'));
        END IF;
        IF EXISTS (SELECT FROM pg_constraint WHERE conrelid='orders'::regclass AND conname='orders_status_check') THEN
          ALTER TABLE orders DROP CONSTRAINT orders_status_check;
          ALTER TABLE orders ADD CONSTRAINT orders_lifecycle_check CHECK(status IN ('pending','paid','cancelled','delivered'));
        END IF;
      END $$;
      CREATE TABLE IF NOT EXISTS payments (
        order_id uuid PRIMARY KEY REFERENCES orders(id), method text NOT NULL CHECK(method IN ('card','paypal')),
        amount_kopecks bigint NOT NULL CHECK(amount_kopecks BETWEEN 0 AND 9007199254740991)
      );
      CREATE TABLE IF NOT EXISTS refunds (
        order_id uuid PRIMARY KEY REFERENCES payments(order_id), provider_reference text NOT NULL UNIQUE,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS cancellation_notifications (
        order_id uuid PRIMARY KEY REFERENCES orders(id), user_id uuid NOT NULL REFERENCES users(id), message text NOT NULL
      );
      ALTER TABLE products ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'RUB' CHECK(currency IN ('RUB','USD','EUR'));
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS assembly_started boolean NOT NULL DEFAULT false;
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_kopecks bigint NOT NULL DEFAULT 0 CHECK(discount_kopecks BETWEEN 0 AND total_kopecks);
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS promo_code text;
      ALTER TABLE refunds ADD COLUMN IF NOT EXISTS reason text;
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'RUB' CHECK(currency IN ('RUB','USD','EUR'));
      ALTER TABLE payments ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'RUB' CHECK(currency IN ('RUB','USD','EUR'));
    `)
  })
}
