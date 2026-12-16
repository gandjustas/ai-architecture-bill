import { Pool } from 'pg';
import { createPool, transaction } from './db';

export async function migrate(pool: Pool): Promise<void> {
  await transaction(pool, async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('store-orders'), hashtext(current_schema()))");
    await client.query(`
      CREATE TABLE IF NOT EXISTS users (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        email text NOT NULL UNIQUE,
        password_hash text NOT NULL,
        role text NOT NULL DEFAULT 'customer' CHECK (role IN ('customer', 'admin'))
      );

      CREATE TABLE IF NOT EXISTS sessions (
        token_hash text PRIMARY KEY,
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires_at timestamptz NOT NULL DEFAULT (now() + interval '1 day')
      );

      CREATE TABLE IF NOT EXISTS products (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        name text NOT NULL,
        price_cents integer NOT NULL CHECK (price_cents >= 0),
        stock integer NOT NULL CHECK (stock >= 0)
      );

      CREATE TABLE IF NOT EXISTS cart_items (
        user_id uuid NOT NULL REFERENCES users(id),
        product_id uuid NOT NULL REFERENCES products(id),
        quantity integer NOT NULL CHECK (quantity > 0),
        PRIMARY KEY (user_id, product_id)
      );

      CREATE TABLE IF NOT EXISTS orders (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL REFERENCES users(id),
        status text NOT NULL DEFAULT 'pending_payment'
          CHECK (status IN ('pending_payment', 'paid', 'cancelled')),
        total_cents bigint NOT NULL CHECK (total_cents BETWEEN 0 AND 9007199254740991),
        payment_reference uuid UNIQUE,
        created_at timestamptz NOT NULL DEFAULT now(),
        CHECK ((status = 'paid') = (payment_reference IS NOT NULL))
      );

      CREATE INDEX IF NOT EXISTS orders_user_created_idx ON orders (user_id, created_at DESC, id DESC);

      ALTER TABLE orders
        ADD COLUMN IF NOT EXISTS payment_method text
          CHECK (payment_method IS NULL OR (payment_method IN ('card', 'paypal') AND status = 'paid')),
        ADD COLUMN IF NOT EXISTS paypal_checkout_id uuid UNIQUE;

      UPDATE orders SET payment_method = 'card' WHERE status = 'paid' AND payment_method IS NULL;

      CREATE TABLE IF NOT EXISTS order_items (
        order_id uuid NOT NULL REFERENCES orders(id),
        product_id uuid NOT NULL REFERENCES products(id),
        name text NOT NULL,
        price_cents integer NOT NULL CHECK (price_cents >= 0),
        quantity integer NOT NULL CHECK (quantity > 0),
        PRIMARY KEY (order_id, product_id)
      );
    `);
  });
}

if (require.main === module) {
  async function main() {
    const pool = createPool();
    try {
      await migrate(pool);
    } finally {
      await pool.end();
    }
  }

  main().catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}
