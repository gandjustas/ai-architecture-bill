import { Pool, PoolClient } from "pg";

export async function transaction<T>(pool: Pool, action: (db: PoolClient) => Promise<T>) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const result = await action(db);
    await db.query("COMMIT");
    return result;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    db.release();
  }
}

export function initialize(pool: Pool) {
  return transaction(pool, async db => {
    await db.query("SELECT pg_advisory_xact_lock(42653109)");
    await db.query(`
      CREATE TABLE IF NOT EXISTS users (
        id serial PRIMARY KEY, email text UNIQUE NOT NULL, password_hash text NOT NULL,
        role text NOT NULL DEFAULT 'customer'
      );
      ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
      DO $$ BEGIN
        IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='users'::regclass
                       AND conname='users_allowed_role') THEN
          ALTER TABLE users ADD CONSTRAINT users_allowed_role
            CHECK (role IN ('customer','admin','manager','support'));
        END IF;
      END $$;
      CREATE TABLE IF NOT EXISTS sessions (
        digest text PRIMARY KEY, user_id integer NOT NULL REFERENCES users(id),
        expires_at timestamptz NOT NULL DEFAULT now() + interval '7 days'
      );
      CREATE TABLE IF NOT EXISTS products (
        id serial PRIMARY KEY, name text NOT NULL,
        price_kopecks integer NOT NULL CHECK (price_kopecks >= 0),
        stock integer NOT NULL CHECK (stock >= 0)
      );
      CREATE TABLE IF NOT EXISTS cart_items (
        user_id integer REFERENCES users(id), product_id integer REFERENCES products(id),
        quantity integer NOT NULL CHECK (quantity > 0), PRIMARY KEY(user_id,product_id)
      );
      CREATE TABLE IF NOT EXISTS orders (
        id serial PRIMARY KEY, user_id integer NOT NULL REFERENCES users(id),
        status text NOT NULL DEFAULT 'pending',
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS orders_user_idx ON orders(user_id);
      ALTER TABLE users ADD COLUMN IF NOT EXISTS region text;
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_address jsonb;
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_region text
        GENERATED ALWAYS AS (delivery_address->>'region') STORED;
      CREATE INDEX IF NOT EXISTS orders_region_idx ON orders(lower(delivery_region));
      ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
      DO $$ BEGIN
        IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='orders'::regclass
                       AND conname='orders_lifecycle_check') THEN
          ALTER TABLE orders ADD CONSTRAINT orders_lifecycle_check
            CHECK (status IN ('pending','paid','delivered','cancelled'));
        END IF;
      END $$;
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_method text CHECK (payment_method IN ('card','paypal'));
      UPDATE orders SET payment_method='card' WHERE status='paid' AND payment_method IS NULL;
      CREATE TABLE IF NOT EXISTS refunds (
        order_id integer PRIMARY KEY REFERENCES orders(id),
        provider text NOT NULL CHECK (provider IN ('card','paypal')),
        amount_kopecks numeric NOT NULL CHECK (amount_kopecks >= 0),
        provider_ref text NOT NULL UNIQUE
      );
      CREATE TABLE IF NOT EXISTS cancellation_notifications (
        order_id integer PRIMARY KEY REFERENCES orders(id), recipient text NOT NULL, message text NOT NULL
      );
      CREATE TABLE IF NOT EXISTS order_items (
        order_id integer REFERENCES orders(id), product_id integer REFERENCES products(id),
        name text NOT NULL, price_kopecks integer NOT NULL CHECK (price_kopecks >= 0),
        quantity integer NOT NULL CHECK (quantity > 0), PRIMARY KEY(order_id, product_id)
      );
      ALTER TABLE products ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'RUB'
        CHECK (currency IN ('RUB','USD','EUR'));
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'RUB'
        CHECK (currency IN ('RUB','USD','EUR'));
      ALTER TABLE refunds ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'RUB'
        CHECK (currency IN ('RUB','USD','EUR'));
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS assembly_started boolean NOT NULL DEFAULT false;
      UPDATE orders SET assembly_started=true WHERE status='delivered' AND NOT assembly_started;
      ALTER TABLE refunds ADD COLUMN IF NOT EXISTS reason text;
      ALTER TABLE orders
        ADD COLUMN IF NOT EXISTS promo_code text,
        ADD COLUMN IF NOT EXISTS subtotal_kopecks numeric,
        ADD COLUMN IF NOT EXISTS discount_kopecks numeric NOT NULL DEFAULT 0
          CHECK (discount_kopecks >= 0 AND discount_kopecks * 2 <= subtotal_kopecks);
      UPDATE orders o SET subtotal_kopecks=(
        SELECT sum(i.price_kopecks::bigint * i.quantity) FROM order_items i WHERE i.order_id=o.id
      ) WHERE subtotal_kopecks IS NULL;
      ALTER TABLE orders ALTER COLUMN subtotal_kopecks SET NOT NULL;
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS total_kopecks numeric
        GENERATED ALWAYS AS (subtotal_kopecks - discount_kopecks) STORED;
      CREATE TABLE IF NOT EXISTS payments (
        id serial PRIMARY KEY, order_id integer NOT NULL REFERENCES orders(id),
        payment_method text NOT NULL CHECK (payment_method IN ('card','paypal')),
        amount_kopecks numeric NOT NULL CHECK (amount_kopecks >= 0),
        currency text NOT NULL CHECK (currency IN ('RUB','USD','EUR'))
      );
      CREATE INDEX IF NOT EXISTS payments_order_idx ON payments(order_id);
      ALTER TABLE refunds ADD COLUMN IF NOT EXISTS payment_id integer REFERENCES payments(id);
      DO $$ BEGIN
        IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='refunds'::regclass
                       AND conname IN ('refunds_payment_pk','refunds_id_pk')) THEN
          INSERT INTO payments(order_id,payment_method,amount_kopecks,currency)
            SELECT id,payment_method,total_kopecks,currency FROM orders WHERE payment_method IS NOT NULL;
          UPDATE refunds r SET payment_id=p.id FROM payments p WHERE p.order_id=r.order_id;
          ALTER TABLE refunds DROP CONSTRAINT refunds_pkey;
          ALTER TABLE refunds ADD CONSTRAINT refunds_payment_pk PRIMARY KEY(payment_id);
        END IF;
      END $$;
      CREATE TABLE IF NOT EXISTS item_returns (
        return_id uuid NOT NULL, order_id integer NOT NULL, product_id integer NOT NULL,
        quantity integer NOT NULL CHECK (quantity > 0),
        PRIMARY KEY(return_id,product_id),
        FOREIGN KEY(order_id,product_id) REFERENCES order_items(order_id,product_id)
      );
      CREATE INDEX IF NOT EXISTS item_returns_order_idx ON item_returns(order_id,product_id);
      ALTER TABLE refunds ADD COLUMN IF NOT EXISTS return_id uuid;
      DO $$ BEGIN
        IF EXISTS (SELECT FROM pg_constraint WHERE conrelid='refunds'::regclass
                   AND conname='refunds_payment_pk') THEN
          ALTER TABLE refunds DROP CONSTRAINT refunds_payment_pk;
          ALTER TABLE refunds ADD COLUMN id bigserial;
          ALTER TABLE refunds ADD CONSTRAINT refunds_id_pk PRIMARY KEY(id);
        END IF;
      END $$;
      CREATE INDEX IF NOT EXISTS refunds_payment_idx ON refunds(payment_id);
    `);
  });
}
