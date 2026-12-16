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

      ALTER TABLE users
        ADD COLUMN IF NOT EXISTS region text CHECK (char_length(region) BETWEEN 1 AND 100);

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
          CHECK (status IN ('pending_payment', 'paid', 'delivered', 'cancelled')),
        total_cents bigint NOT NULL CHECK (total_cents BETWEEN 0 AND 9007199254740991),
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE INDEX IF NOT EXISTS orders_user_created_idx ON orders (user_id, created_at DESC, id DESC);

      ALTER TABLE products
        ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR'));

      ALTER TABLE orders
        ADD COLUMN IF NOT EXISTS delivery_region text CHECK (char_length(delivery_region) BETWEEN 1 AND 100),
        ADD COLUMN IF NOT EXISTS delivery_line1 text
          CONSTRAINT orders_delivery_address_check CHECK (
            (delivery_region IS NULL) = (delivery_line1 IS NULL) AND
            (delivery_line1 IS NULL OR char_length(delivery_line1) BETWEEN 1 AND 500)
          ),
        ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR')),
        ADD COLUMN IF NOT EXISTS pending_cancellation_reason text,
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

      CREATE INDEX IF NOT EXISTS orders_delivery_region_created_idx ON orders (delivery_region, created_at DESC, id DESC);

      CREATE TABLE IF NOT EXISTS order_paypal_checkouts (
        id uuid PRIMARY KEY,
        order_id uuid NOT NULL REFERENCES orders(id),
        amount_cents bigint NOT NULL CHECK (amount_cents BETWEEN 0 AND 9007199254740991)
      );
      CREATE INDEX IF NOT EXISTS order_paypal_checkouts_order_idx ON order_paypal_checkouts (order_id, amount_cents);

      CREATE TABLE IF NOT EXISTS order_payments (
        reference uuid PRIMARY KEY,
        order_id uuid NOT NULL REFERENCES orders(id),
        method text NOT NULL CHECK (method IN ('card', 'paypal')),
        amount_cents bigint NOT NULL CHECK (amount_cents BETWEEN 0 AND 9007199254740991),
        checkout_id uuid UNIQUE REFERENCES order_paypal_checkouts(id),
        idempotency_key text,
        UNIQUE (order_id, idempotency_key)
      );

      CREATE TABLE IF NOT EXISTS payment_refunds (
        payment_reference uuid PRIMARY KEY REFERENCES order_payments(reference),
        reference uuid NOT NULL UNIQUE,
        reason text
      );

      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM pg_attribute
          WHERE attrelid = 'orders'::regclass AND attname = 'payment_reference' AND NOT attisdropped
        ) THEN
          ALTER TABLE orders
            ADD COLUMN IF NOT EXISTS payment_method text,
            ADD COLUMN IF NOT EXISTS paypal_checkout_id uuid;

          INSERT INTO order_paypal_checkouts (id, order_id, amount_cents)
          SELECT paypal_checkout_id, id, total_cents FROM orders WHERE paypal_checkout_id IS NOT NULL;

          INSERT INTO order_payments (reference, order_id, method, amount_cents, checkout_id)
          SELECT payment_reference, id, COALESCE(payment_method, 'card'), total_cents,
                 CASE WHEN payment_method = 'paypal' THEN paypal_checkout_id END
          FROM orders WHERE payment_reference IS NOT NULL;

          IF to_regclass(format('%I.order_refunds', current_schema())) IS NOT NULL THEN
            INSERT INTO payment_refunds (payment_reference, reference, reason)
            SELECT o.payment_reference, r.reference, o.cancellation_reason
            FROM order_refunds r JOIN orders o ON o.id = r.order_id;
            DROP TABLE order_refunds;
          END IF;

          ALTER TABLE orders
            DROP COLUMN payment_reference,
            DROP COLUMN payment_method,
            DROP COLUMN paypal_checkout_id,
            DROP CONSTRAINT orders_status_check,
            ADD CONSTRAINT orders_status_check CHECK (status IN ('pending_payment', 'paid', 'delivered', 'cancelled'));
        END IF;
      END $$;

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

      ALTER TABLE order_items ADD COLUMN IF NOT EXISTS returned_quantity integer NOT NULL DEFAULT 0
        CONSTRAINT order_items_returned_quantity_check CHECK (returned_quantity BETWEEN 0 AND quantity);

      CREATE TABLE IF NOT EXISTS order_returns (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        order_id uuid NOT NULL REFERENCES orders(id),
        amount_cents bigint NOT NULL CHECK (amount_cents BETWEEN 0 AND 9007199254740991),
        reason text NOT NULL,
        idempotency_key text,
        created_at timestamptz NOT NULL DEFAULT now(),
        completed_at timestamptz,
        UNIQUE (order_id, idempotency_key)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS order_returns_pending_idx ON order_returns(order_id) WHERE completed_at IS NULL;

      CREATE TABLE IF NOT EXISTS order_return_items (
        return_id uuid NOT NULL REFERENCES order_returns(id),
        product_id uuid NOT NULL REFERENCES products(id),
        quantity integer NOT NULL CHECK (quantity > 0),
        amount_cents bigint NOT NULL CHECK (amount_cents BETWEEN 0 AND 9007199254740991),
        PRIMARY KEY (return_id, product_id)
      );

      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_attribute
          WHERE attrelid = 'payment_refunds'::regclass AND attname = 'amount_cents' AND NOT attisdropped
        ) THEN
          ALTER TABLE payment_refunds ADD COLUMN amount_cents bigint;
          UPDATE payment_refunds r SET amount_cents = p.amount_cents
          FROM order_payments p WHERE p.reference = r.payment_reference;
          ALTER TABLE payment_refunds
            ALTER COLUMN amount_cents SET NOT NULL,
            ADD CONSTRAINT payment_refunds_amount_check CHECK (amount_cents BETWEEN 0 AND 9007199254740991),
            DROP CONSTRAINT payment_refunds_pkey,
            DROP CONSTRAINT payment_refunds_reference_key,
            ADD CONSTRAINT payment_refunds_pkey PRIMARY KEY (reference);
        END IF;
      END $$;

      ALTER TABLE payment_refunds ADD COLUMN IF NOT EXISTS return_id uuid REFERENCES order_returns(id);
      CREATE INDEX IF NOT EXISTS payment_refunds_payment_idx ON payment_refunds(payment_reference);
      CREATE INDEX IF NOT EXISTS payment_refunds_return_idx ON payment_refunds(return_id);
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
