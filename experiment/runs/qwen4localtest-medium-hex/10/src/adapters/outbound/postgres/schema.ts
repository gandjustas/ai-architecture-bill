import { Pool } from 'pg';

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('buyer', 'admin')),
  region TEXT NOT NULL DEFAULT 'DEFAULT',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Migration: user regions (for databases created earlier).
ALTER TABLE users ADD COLUMN IF NOT EXISTS region TEXT NOT NULL DEFAULT 'DEFAULT';

CREATE TABLE IF NOT EXISTS products (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL,
  price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
  stock INTEGER NOT NULL CHECK (stock >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cart_items (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES products(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (user_id, product_id)
);

CREATE TABLE IF NOT EXISTS orders (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id),
  status TEXT NOT NULL CHECK (status IN ('pending', 'paid', 'delivered', 'cancelled')),
  subtotal_cents INTEGER NOT NULL DEFAULT 0 CHECK (subtotal_cents >= 0),
  discount_cents INTEGER NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
  promo_code TEXT,
  total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
  currency TEXT NOT NULL DEFAULT 'RUB',
  assembly_started BOOLEAN NOT NULL DEFAULT false,
  delivery_region TEXT NOT NULL DEFAULT 'DEFAULT',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Migration: order delivery regions (for databases created earlier).
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_region TEXT NOT NULL DEFAULT 'DEFAULT';

-- Migration: allow the 'delivered' status on databases created earlier.
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
ALTER TABLE orders ADD CONSTRAINT orders_status_check
  CHECK (status IN ('pending', 'paid', 'delivered', 'cancelled'));

CREATE TABLE IF NOT EXISTS order_items (
  id UUID PRIMARY KEY,
  order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id UUID NOT NULL,
  name TEXT NOT NULL,
  price_cents INTEGER NOT NULL,
  quantity INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_orders_user_id ON orders(user_id);

CREATE TABLE IF NOT EXISTS payments (
  id UUID PRIMARY KEY,
  order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  amount_cents INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('approved', 'declined')),
  method TEXT NOT NULL DEFAULT 'card',
  details TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_payments_order_id ON payments(order_id);

CREATE TABLE IF NOT EXISTS refunds (
  id UUID PRIMARY KEY,
  payment_id UUID NOT NULL REFERENCES payments(id),
  order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  currency TEXT NOT NULL DEFAULT 'RUB',
  method TEXT NOT NULL CHECK (method IN ('card', 'paypal')),
  reason TEXT NOT NULL DEFAULT '',
  refund_items JSONB NOT NULL DEFAULT '[]',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Migration: positions returned by partial refunds.
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS refund_items JSONB NOT NULL DEFAULT '[]';

CREATE INDEX IF NOT EXISTS idx_refunds_order_id ON refunds(order_id);

-- Migration from the previous schema (card_last4 column, no method column).
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'payments' AND column_name = 'card_last4'
  ) THEN
    ALTER TABLE payments RENAME COLUMN card_last4 TO details;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'payments' AND column_name = 'method'
  ) THEN
    ALTER TABLE payments ADD COLUMN method TEXT NOT NULL DEFAULT 'card';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'payments_method_check'
  ) THEN
    ALTER TABLE payments ADD CONSTRAINT payments_method_check
      CHECK (method IN ('card', 'paypal'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS products (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL,
  price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
  currency TEXT NOT NULL DEFAULT 'RUB',
  stock INTEGER NOT NULL CHECK (stock >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Migration: allow the manager and support roles on existing databases.
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check
  CHECK (role IN ('buyer', 'admin', 'manager', 'support'));

-- Migration: multi-currency support (currency columns on existing tables).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'products' AND column_name = 'currency'
  ) THEN
    ALTER TABLE products ADD COLUMN currency TEXT NOT NULL DEFAULT 'RUB';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'products_currency_check') THEN
    ALTER TABLE products ADD CONSTRAINT products_currency_check
      CHECK (currency IN ('RUB', 'USD', 'EUR'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'orders' AND column_name = 'currency'
  ) THEN
    ALTER TABLE orders ADD COLUMN currency TEXT NOT NULL DEFAULT 'RUB';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orders_currency_check') THEN
    ALTER TABLE orders ADD CONSTRAINT orders_currency_check
      CHECK (currency IN ('RUB', 'USD', 'EUR'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'payments' AND column_name = 'currency'
  ) THEN
    ALTER TABLE payments ADD COLUMN currency TEXT NOT NULL DEFAULT 'RUB';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payments_currency_check') THEN
    ALTER TABLE payments ADD CONSTRAINT payments_currency_check
      CHECK (currency IN ('RUB', 'USD', 'EUR'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'refunds' AND column_name = 'currency'
  ) THEN
    ALTER TABLE refunds ADD COLUMN currency TEXT NOT NULL DEFAULT 'RUB';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'refunds_currency_check') THEN
    ALTER TABLE refunds ADD CONSTRAINT refunds_currency_check
      CHECK (currency IN ('RUB', 'USD', 'EUR'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'orders' AND column_name = 'assembly_started'
  ) THEN
    ALTER TABLE orders ADD COLUMN assembly_started BOOLEAN NOT NULL DEFAULT false;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'refunds' AND column_name = 'reason'
  ) THEN
    ALTER TABLE refunds ADD COLUMN reason TEXT NOT NULL DEFAULT '';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'orders' AND column_name = 'subtotal_cents'
  ) THEN
    ALTER TABLE orders ADD COLUMN subtotal_cents INTEGER NOT NULL DEFAULT 0;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'orders' AND column_name = 'discount_cents'
  ) THEN
    ALTER TABLE orders ADD COLUMN discount_cents INTEGER NOT NULL DEFAULT 0;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'orders' AND column_name = 'promo_code'
  ) THEN
    ALTER TABLE orders ADD COLUMN promo_code TEXT;
  END IF;

  -- Backfill legacy rows created before discounts existed:
  -- their subtotal equals the total and no discount/promo was applied.
  UPDATE orders
     SET subtotal_cents = total_cents
   WHERE subtotal_cents = 0 AND discount_cents = 0 AND promo_code IS NULL;
END $$;
`;

/** Applies the database schema. Idempotent. */
export class PostgresSchema {
  constructor(private readonly pool: Pool) {}

  async init(): Promise<void> {
    await this.pool.query(SCHEMA_SQL);
  }

  /** Wipes all data. Used by tests. */
  async reset(): Promise<void> {
    await this.pool.query(
      'TRUNCATE refunds, payments, order_items, orders, cart_items, products, users RESTART IDENTITY CASCADE',
    );
  }
}