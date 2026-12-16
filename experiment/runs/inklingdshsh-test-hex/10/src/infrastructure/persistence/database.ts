import { Pool } from 'pg';
import type { TransactionHandle, TransactionManager } from '../../shared/transaction.js';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'buyer' CHECK (role IN ('buyer','manager','support','admin')),
  region TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Migration for databases created before the region column existed.
ALTER TABLE users ADD COLUMN IF NOT EXISTS region TEXT;

-- Migration for databases created before manager/support existed.
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('buyer','manager','support','admin'));

CREATE TABLE IF NOT EXISTS products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  price_kopecks BIGINT NOT NULL CHECK (price_kopecks >= 0),
  stock INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
  currency TEXT NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB','USD','EUR')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Migration for databases created before currency existed.
ALTER TABLE products ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB';
ALTER TABLE products DROP CONSTRAINT IF EXISTS products_currency_check;
ALTER TABLE products ADD CONSTRAINT products_currency_check CHECK (currency IN ('RUB','USD','EUR'));

CREATE TABLE IF NOT EXISTS cart_items (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (user_id, product_id)
);

CREATE TABLE IF NOT EXISTS orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending_payment' CHECK (status IN ('pending_payment','paid','delivered','cancelled')),
  subtotal_kopecks BIGINT NOT NULL DEFAULT 0 CHECK (subtotal_kopecks >= 0),
  discount_kopecks BIGINT NOT NULL DEFAULT 0 CHECK (discount_kopecks >= 0),
  promo_code TEXT,
  total_kopecks BIGINT NOT NULL CHECK (total_kopecks >= 0),
  currency TEXT NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB','USD','EUR')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  paid_at TIMESTAMPTZ,
  delivered_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  assembly_started_at TIMESTAMPTZ,
  delivery_region TEXT
);

-- Migration for databases created before the delivery region existed.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_region TEXT;

-- Migration for databases created before delivery existed.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ;
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
ALTER TABLE orders ADD CONSTRAINT orders_status_check CHECK (status IN ('pending_payment','paid','delivered','cancelled'));

-- Migration for databases created before assembly existed.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS assembly_started_at TIMESTAMPTZ;

-- Migration for databases created before discounts existed.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS subtotal_kopecks BIGINT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_kopecks BIGINT NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS promo_code TEXT;
UPDATE orders SET subtotal_kopecks = total_kopecks WHERE subtotal_kopecks IS NULL;
ALTER TABLE orders ALTER COLUMN subtotal_kopecks SET NOT NULL;

-- Migration for databases created before currency existed.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB';
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_currency_check;
ALTER TABLE orders ADD CONSTRAINT orders_currency_check CHECK (currency IN ('RUB','USD','EUR'));

CREATE TABLE IF NOT EXISTS order_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES products(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  price_kopecks BIGINT NOT NULL CHECK (price_kopecks >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  amount_kopecks BIGINT NOT NULL CHECK (amount_kopecks >= 0),
  currency TEXT NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB','USD','EUR')),
  method TEXT NOT NULL DEFAULT 'card' CHECK (method IN ('card','paypal')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','succeeded','failed')),
  card_last4 TEXT,
  provider_ref TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Migration for databases created before the method column existed.
ALTER TABLE payments ADD COLUMN IF NOT EXISTS method TEXT NOT NULL DEFAULT 'card' CHECK (method IN ('card','paypal'));

-- Migration for databases created before currency existed.
ALTER TABLE payments ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB';
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_currency_check;
ALTER TABLE payments ADD CONSTRAINT payments_currency_check CHECK (currency IN ('RUB','USD','EUR'));

CREATE TABLE IF NOT EXISTS refunds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  payment_id UUID NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
  method TEXT NOT NULL CHECK (method IN ('card','paypal')),
  amount_kopecks BIGINT NOT NULL CHECK (amount_kopecks >= 0),
  currency TEXT NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB','USD','EUR')),
  status TEXT NOT NULL DEFAULT 'succeeded' CHECK (status IN ('succeeded','failed')),
  provider_ref TEXT,
  reason TEXT,
  items JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Migration for databases created before currency existed.
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB';
ALTER TABLE refunds DROP CONSTRAINT IF EXISTS refunds_currency_check;
ALTER TABLE refunds ADD CONSTRAINT refunds_currency_check CHECK (currency IN ('RUB','USD','EUR'));

-- Migration for databases created before the cancellation reason existed.
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS reason TEXT;

-- Migration for databases created before item-level breakdown existed.
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS items JSONB;

CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id);
CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);
CREATE INDEX IF NOT EXISTS idx_payments_order ON payments(order_id);
CREATE INDEX IF NOT EXISTS idx_refunds_order ON refunds(order_id);
`;

export function createPool(connectionString: string): Pool {
  return new Pool({ connectionString, max: 10 });
}

export async function initSchema(pool: Pool): Promise<void> {
  await pool.query(SCHEMA);
}

/** PostgreSQL-backed unit of work. Repositories receive the tx handle;
 *  the executor interface deliberately avoids leaking driver types. */
export class PgTransactionManager implements TransactionManager {
  constructor(private readonly pool: Pool) {}

  async withTransaction<T>(fn: (tx: TransactionHandle) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const tx: TransactionHandle = {
        query: <Q = Record<string, unknown>>(text: string, params?: unknown[]) =>
          client.query(text, params) as unknown as Promise<{ rows: Q[] }>,
      };
      const result = await fn(tx);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
}
