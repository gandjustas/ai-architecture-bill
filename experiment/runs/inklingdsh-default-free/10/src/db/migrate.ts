import { pool } from '../db';

/**
 * Schema is idempotent — safe to run repeatedly.
 * A simple `schema_migrations` table tracks the current version.
 */

const MIGRATIONS: { version: string; sql: string }[] = [
  {
    version: '001_init',
    sql: `
      CREATE TABLE IF NOT EXISTS users (
        id            SERIAL PRIMARY KEY,
        email         TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        role          TEXT NOT NULL CHECK (role IN ('customer', 'admin')),
        created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS products (
        id            SERIAL PRIMARY KEY,
        name          TEXT NOT NULL,
        description   TEXT,
        price_kopecks BIGINT NOT NULL CHECK (price_kopecks >= 0),
        stock         INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
        created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS cart_items (
        id         SERIAL PRIMARY KEY,
        user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
        quantity   INTEGER NOT NULL CHECK (quantity > 0),
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE (user_id, product_id)
      );

      CREATE TABLE IF NOT EXISTS orders (
        id           SERIAL PRIMARY KEY,
        user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        status       TEXT NOT NULL CHECK (status IN ('pending', 'paid', 'cancelled')),
        total_kopecks BIGINT NOT NULL CHECK (total_kopecks >= 0),
        created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
        paid_at      TIMESTAMPTZ,
        cancelled_at TIMESTAMPTZ
      );

      CREATE TABLE IF NOT EXISTS order_items (
        id                 SERIAL PRIMARY KEY,
        order_id           INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        product_id         INTEGER NOT NULL REFERENCES products(id),
        product_name       TEXT NOT NULL,
        price_kopecks      BIGINT NOT NULL,
        quantity           INTEGER NOT NULL CHECK (quantity > 0),
        line_total_kopecks BIGINT NOT NULL CHECK (line_total_kopecks >= 0)
      );

      CREATE INDEX IF NOT EXISTS idx_cart_items_user ON cart_items(user_id);
      CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id);
      CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
      CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);
    `,
  },
  {
    version: '002_refunds_and_delivery',
    sql: `
      -- Add the 'delivered' status and the columns needed for payments,
      -- delivery and refunds.
      ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
      ALTER TABLE orders ADD CONSTRAINT orders_status_check
        CHECK (status IN ('pending', 'paid', 'delivered', 'cancelled'));

      ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ;
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS refunded_at TIMESTAMPTZ;
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS refund_transaction_id TEXT;
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_method TEXT
        CHECK (payment_method IN ('card', 'paypal'));
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_transaction_id TEXT;
    `,
  },
  {
    version: '003_currencies',
    sql: `
      -- Multi-currency support: RUB, USD and EUR. Existing rows default to RUB.
      ALTER TABLE products ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB';
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB';

      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'products_currency_check') THEN
          ALTER TABLE products ADD CONSTRAINT products_currency_check
            CHECK (currency IN ('RUB', 'USD', 'EUR'));
        END IF;
      END $$;

      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orders_currency_check') THEN
          ALTER TABLE orders ADD CONSTRAINT orders_currency_check
            CHECK (currency IN ('RUB', 'USD', 'EUR'));
        END IF;
      END $$;
    `,
  },
  {
    version: '004_manager_support_roles',
    sql: `
      -- New roles: manager (sees all orders) and support (sees payments,
      -- cannot refund). Existing roles are unchanged.
      ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
      ALTER TABLE users ADD CONSTRAINT users_role_check
        CHECK (role IN ('customer', 'manager', 'support', 'admin'));
    `,
  },
  {
    version: '005_assembly_and_cancellation_reason',
    sql: `
      -- Assembly stage: once assembly has started an order cannot be cancelled.
      -- Cancellation reason is recorded on the order when it is cancelled.
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS assembly_started_at TIMESTAMPTZ;
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancel_reason TEXT;
    `,
  },
  {
    version: '006_order_discounts',
    sql: `
      -- Order discount: total_kopecks is the amount after the discount;
      -- discount_kopecks is how much was subtracted (0 when discounted).
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_kopecks BIGINT NOT NULL DEFAULT 0;
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS promo_code TEXT;
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orders_discount_check') THEN
          ALTER TABLE orders ADD CONSTRAINT orders_discount_check CHECK (discount_kopecks >= 0);
        END IF;
      END $$;
    `,
  },
  {
    version: '007_partial_payments',
    sql: `
      -- Multiple successful payments per order (card or PayPal, in any mix).
      CREATE TABLE IF NOT EXISTS order_payments (
        id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        order_id       BIGINT NOT NULL REFERENCES orders(id),
        amount_kopecks BIGINT NOT NULL CHECK (amount_kopecks > 0),
        currency       TEXT NOT NULL CHECK (currency IN ('RUB', 'USD', 'EUR')),
        method         TEXT NOT NULL CHECK (method IN ('card', 'paypal')),
        transaction_id TEXT NOT NULL,
        created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS order_payments_order_id_idx ON order_payments(order_id);

      -- Backfill payments for already-paid orders (idempotent).
      INSERT INTO order_payments (order_id, amount_kopecks, currency, method, transaction_id, created_at)
      SELECT id, total_kopecks, currency, payment_method, payment_transaction_id, paid_at
      FROM orders
      WHERE status IN ('paid', 'delivered')
        AND payment_transaction_id IS NOT NULL
        AND payment_method IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM order_payments op WHERE op.order_id = orders.id);
    `,
  },
  {
    version: '008_regions',
    sql: `
      -- Region-scoped access: users carry a region; orders carry a delivery
      -- region (derived from the delivery address given at checkout).
      ALTER TABLE users ADD COLUMN IF NOT EXISTS region TEXT;
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_address TEXT;
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_region TEXT;

      -- Historical orders have no address — backfill a neutral region so the
      -- NOT NULL semantics do not break them. Existing users are left with
      -- NULL until they pick a region.
      UPDATE orders SET delivery_address = 'unknown', delivery_region = 'unknown'
        WHERE delivery_region IS NULL;
    `,
  },
  {
    version: '009_partial_refunds',
    sql: `
      -- Partial refunds: a manager/admin can refund part of an order
      -- (by returning positions) without cancelling it. Multiple refunds per
      -- order are allowed; the cumulative amount may not exceed the amount
      -- paid. Items and the per-payment allocation live in the row as JSONB.
      CREATE TABLE IF NOT EXISTS order_refunds (
        id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        order_id        BIGINT NOT NULL REFERENCES orders(id),
        amount_kopecks  BIGINT NOT NULL CHECK (amount_kopecks > 0),
        reason          TEXT NOT NULL,
        -- [{ product_id, quantity, line_total_kopecks }]
        items           JSONB NOT NULL,
        -- [{ payment_id, method, original_transaction_id, transaction_id, amount_kopecks }]
        allocations     JSONB NOT NULL,
        created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS order_refunds_order_id_idx ON order_refunds(order_id);
    `,
  },
];

export async function migrate(): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version    TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);

  for (const migration of MIGRATIONS) {
    const { rows } = await pool.query(
      'SELECT version FROM schema_migrations WHERE version = $1',
      [migration.version]
    );
    if (rows.length > 0) continue;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(migration.sql);
      await client.query(
        'INSERT INTO schema_migrations(version) VALUES ($1)',
        [migration.version]
      );
      await client.query('COMMIT');
      // eslint-disable-next-line no-console
      console.log(`[migrate] applied ${migration.version}`);
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }
}

// Run directly: `node dist/db/migrate.js`
if (require.main === module) {
  migrate()
    .then(() => {
      console.log('[migrate] done');
      process.exit(0);
    })
    .catch((err) => {
      console.error('[migrate] failed:', err);
      process.exit(1);
    });
}
