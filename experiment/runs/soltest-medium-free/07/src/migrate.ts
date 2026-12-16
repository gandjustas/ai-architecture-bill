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
        role text NOT NULL DEFAULT 'customer',
        CONSTRAINT users_role_values_check CHECK (role IN ('customer', 'admin', 'manager', 'support'))
      );

      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conrelid = 'users'::regclass AND conname = 'users_role_values_check'
        ) THEN
          ALTER TABLE users
            DROP CONSTRAINT users_role_check,
            ADD CONSTRAINT users_role_values_check CHECK (role IN ('customer', 'admin', 'manager', 'support'));
        END IF;
      END $$;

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

      ALTER TABLE products
        ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR'));

      ALTER TABLE orders
        ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR')),
        ADD COLUMN IF NOT EXISTS payment_method text
          CHECK (payment_method IS NULL OR (payment_method IN ('card', 'paypal') AND status = 'paid')),
        ADD COLUMN IF NOT EXISTS paypal_checkout_id uuid UNIQUE;

      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conrelid = 'orders'::regclass AND conname = 'orders_payment_state_check'
        ) THEN
          UPDATE orders SET payment_method = 'card' WHERE status = 'paid' AND payment_method IS NULL;

          ALTER TABLE orders
            DROP CONSTRAINT orders_status_check,
            DROP CONSTRAINT orders_check,
            DROP CONSTRAINT orders_check1,
            ADD CONSTRAINT orders_status_check CHECK (status IN ('pending_payment', 'paid', 'delivered', 'cancelled')),
            ADD CONSTRAINT orders_payment_state_check CHECK (
              (payment_method IS NULL OR payment_method IN ('card', 'paypal'))
              AND (payment_method IS NULL) = (payment_reference IS NULL)
              AND (status NOT IN ('paid', 'delivered') OR payment_reference IS NOT NULL)
              AND (status <> 'pending_payment' OR payment_reference IS NULL)
            );
        END IF;
      END $$;

      ALTER TABLE orders
        ADD COLUMN IF NOT EXISTS discount_cents bigint NOT NULL DEFAULT 0
          CONSTRAINT orders_discount_check CHECK (
            discount_cents BETWEEN 0 AND total_cents AND total_cents + discount_cents <= 9007199254740991
          ),
        ADD COLUMN IF NOT EXISTS promo_code text
          CONSTRAINT orders_promo_code_check CHECK (promo_code = 'SALE20'),
        ADD COLUMN IF NOT EXISTS assembly_started boolean NOT NULL DEFAULT false
          CONSTRAINT orders_assembly_state_check CHECK (NOT assembly_started OR status <> 'cancelled'),
        ADD COLUMN IF NOT EXISTS cancellation_reason text
          CONSTRAINT orders_cancellation_reason_check CHECK (
            cancellation_reason IS NULL OR (status = 'cancelled' AND char_length(cancellation_reason) BETWEEN 1 AND 500)
          );

      CREATE TABLE IF NOT EXISTS order_refunds (
        order_id uuid PRIMARY KEY REFERENCES orders(id),
        provider text NOT NULL CHECK (provider IN ('card', 'paypal')),
        reference uuid NOT NULL UNIQUE,
        amount_cents bigint NOT NULL CHECK (amount_cents BETWEEN 0 AND 9007199254740991)
      );

      CREATE TABLE IF NOT EXISTS cancellation_notifications (
        order_id uuid PRIMARY KEY REFERENCES orders(id),
        recipient text NOT NULL,
        message text NOT NULL,
        sent_at timestamptz NOT NULL DEFAULT now()
      );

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
