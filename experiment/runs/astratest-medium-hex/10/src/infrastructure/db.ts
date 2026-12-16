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
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_id uuid NOT NULL REFERENCES orders(id),
        method text NOT NULL CHECK(method IN ('card','paypal')),
        amount_kopecks bigint NOT NULL CHECK(amount_kopecks BETWEEN 0 AND 9007199254740991)
      );
      CREATE TABLE IF NOT EXISTS refunds (
        payment_id uuid PRIMARY KEY REFERENCES payments(id), provider_reference text NOT NULL UNIQUE,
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
      DO $$ BEGIN
        IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='payments'::regclass AND attname='id' AND NOT attisdropped) THEN
          ALTER TABLE payments ADD COLUMN id uuid;
          UPDATE payments SET id=order_id;
          ALTER TABLE refunds DROP CONSTRAINT refunds_order_id_fkey;
          ALTER TABLE payments DROP CONSTRAINT payments_pkey;
          ALTER TABLE payments ADD PRIMARY KEY(id);
          ALTER TABLE payments ALTER COLUMN id SET DEFAULT gen_random_uuid();
          ALTER TABLE refunds RENAME COLUMN order_id TO payment_id;
          ALTER TABLE refunds ADD FOREIGN KEY(payment_id) REFERENCES payments(id);
        END IF;
        IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='orders'::regclass AND attname='paid_kopecks' AND NOT attisdropped) THEN
          ALTER TABLE orders ADD COLUMN paid_kopecks bigint NOT NULL DEFAULT 0 CHECK(paid_kopecks BETWEEN 0 AND total_kopecks);
          UPDATE orders SET paid_kopecks=total_kopecks WHERE status IN ('paid','delivered');
        END IF;
      END $$;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS region text;
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_address jsonb;
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_region text GENERATED ALWAYS AS (delivery_address->>'region') STORED;
      CREATE INDEX IF NOT EXISTS orders_region_idx ON orders(delivery_region);
      CREATE OR REPLACE VIEW order_delivery_regions AS SELECT id AS order_id,delivery_region FROM orders;
      CREATE INDEX IF NOT EXISTS payments_order_idx ON payments(order_id);
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS returned_kopecks bigint NOT NULL DEFAULT 0
        CHECK(returned_kopecks BETWEEN 0 AND total_kopecks-paid_kopecks);
      CREATE TABLE IF NOT EXISTS item_returns (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_id uuid NOT NULL REFERENCES orders(id),
        items jsonb NOT NULL, amount_kopecks bigint NOT NULL CHECK(amount_kopecks>=0), reason text NOT NULL
      );
      DO $$ BEGIN
        IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='refunds'::regclass AND attname='returned_kopecks' AND NOT attisdropped) THEN
          ALTER TABLE refunds ADD COLUMN returned_kopecks bigint CHECK(returned_kopecks>=0);
          UPDATE refunds r SET returned_kopecks=p.amount_kopecks FROM payments p WHERE p.id=r.payment_id;
          ALTER TABLE refunds ALTER COLUMN returned_kopecks SET NOT NULL;
          ALTER TABLE refunds DROP CONSTRAINT refunds_pkey;
          ALTER TABLE refunds ADD COLUMN id uuid PRIMARY KEY DEFAULT gen_random_uuid();
          ALTER TABLE refunds ADD COLUMN item_return_id uuid REFERENCES item_returns(id);
        END IF;
      END $$;
      CREATE INDEX IF NOT EXISTS refunds_payment_idx ON refunds(payment_id);
    `)
  })
}
