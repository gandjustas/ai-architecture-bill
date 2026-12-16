import { Database } from './database';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('customer', 'admin')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS products (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL,
  price_kopecks BIGINT NOT NULL CHECK (price_kopecks >= 0),
  stock INTEGER NOT NULL CHECK (stock >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cart_items (
  customer_id UUID NOT NULL,
  product_id UUID NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (customer_id, product_id)
);

CREATE TABLE IF NOT EXISTS orders (
  id UUID PRIMARY KEY,
  customer_id UUID NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending_payment', 'paid', 'cancelled')),
  total_kopecks BIGINT NOT NULL CHECK (total_kopecks >= 0),
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS orders_customer_idx ON orders (customer_id);

CREATE TABLE IF NOT EXISTS order_items (
  order_id UUID NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  product_id UUID NOT NULL,
  product_name TEXT NOT NULL,
  unit_price_kopecks BIGINT NOT NULL CHECK (unit_price_kopecks >= 0),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (order_id, product_id)
);

CREATE TABLE IF NOT EXISTS payments (
  id UUID PRIMARY KEY,
  order_id UUID NOT NULL,
  amount_kopecks BIGINT NOT NULL CHECK (amount_kopecks >= 0),
  status TEXT NOT NULL CHECK (status IN ('succeeded', 'declined')),
  card_last4 TEXT NOT NULL,
  gateway_transaction_id TEXT,
  failure_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS payments_order_idx ON payments (order_id);

-- v2: payment methods (card, paypal) and pending PayPal payments
ALTER TABLE payments ADD COLUMN IF NOT EXISTS method TEXT NOT NULL DEFAULT 'card';
ALTER TABLE payments ADD COLUMN IF NOT EXISTS provider_reference TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS approval_url TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE payments ALTER COLUMN card_last4 DROP NOT NULL;
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_status_check;
ALTER TABLE payments ADD CONSTRAINT payments_status_check CHECK (status IN ('pending', 'succeeded', 'declined', 'refunded'));
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_method_check;
ALTER TABLE payments ADD CONSTRAINT payments_method_check CHECK (method IN ('card', 'paypal'));

-- v3: delivery, cancellation of paid orders with refunds
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
ALTER TABLE orders ADD CONSTRAINT orders_status_check CHECK (status IN ('pending_payment', 'paid', 'delivered', 'cancelled'));

CREATE TABLE IF NOT EXISTS refunds (
  id UUID PRIMARY KEY,
  payment_id UUID NOT NULL REFERENCES payments (id),
  order_id UUID NOT NULL,
  method TEXT NOT NULL CHECK (method IN ('card', 'paypal')),
  amount_kopecks BIGINT NOT NULL CHECK (amount_kopecks >= 0),
  provider_refund_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS refunds_payment_uidx ON refunds (payment_id);

-- v4: multi-currency (amounts stay in minor units of the currency)
ALTER TABLE products ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB';
ALTER TABLE payments ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB';
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB';
ALTER TABLE products DROP CONSTRAINT IF EXISTS products_currency_check;
ALTER TABLE products ADD CONSTRAINT products_currency_check CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_currency_check;
ALTER TABLE orders ADD CONSTRAINT orders_currency_check CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_currency_check;
ALTER TABLE payments ADD CONSTRAINT payments_currency_check CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE refunds DROP CONSTRAINT IF EXISTS refunds_currency_check;
ALTER TABLE refunds ADD CONSTRAINT refunds_currency_check CHECK (currency IN ('RUB', 'USD', 'EUR'));

-- v5: staff roles
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('customer', 'manager', 'support', 'admin'));

-- v6: assembly stage and cancellation reason
ALTER TABLE orders ADD COLUMN IF NOT EXISTS assembly_started_at TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancellation_reason TEXT;

-- v7: discounts (total_kopecks = subtotal - discount_kopecks)
ALTER TABLE orders ADD COLUMN IF NOT EXISTS promo_code TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_type TEXT CHECK (discount_type IN ('volume', 'promo_code'));
ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_percent INTEGER CHECK (discount_percent BETWEEN 0 AND 100);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_kopecks BIGINT NOT NULL DEFAULT 0 CHECK (discount_kopecks >= 0);

-- v8: partial payments
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'orders' AND column_name = 'paid_kopecks') THEN
    ALTER TABLE orders ADD COLUMN paid_kopecks BIGINT NOT NULL DEFAULT 0 CHECK (paid_kopecks >= 0);
    UPDATE orders SET paid_kopecks = total_kopecks WHERE status IN ('paid', 'delivered');
  END IF;
END $$;
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_no_overpayment;
ALTER TABLE orders ADD CONSTRAINT orders_no_overpayment CHECK (paid_kopecks <= total_kopecks);

-- v9: regions (staff scope) and delivery addresses
ALTER TABLE users ADD COLUMN IF NOT EXISTS region TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_region TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_city TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_street TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_postal_code TEXT;
CREATE INDEX IF NOT EXISTS orders_region_idx ON orders (delivery_region);

-- v10: partial refunds of order items (several refunds per order and per payment)
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS refunded_quantity INTEGER NOT NULL DEFAULT 0;
ALTER TABLE order_items DROP CONSTRAINT IF EXISTS order_items_refunded_quantity_check;
ALTER TABLE order_items ADD CONSTRAINT order_items_refunded_quantity_check CHECK (refunded_quantity BETWEEN 0 AND quantity);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS refunded_kopecks BIGINT NOT NULL DEFAULT 0;
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_no_over_refund;
ALTER TABLE orders ADD CONSTRAINT orders_no_over_refund CHECK (refunded_kopecks BETWEEN 0 AND paid_kopecks);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'payments' AND column_name = 'refunded_kopecks') THEN
    ALTER TABLE payments ADD COLUMN refunded_kopecks BIGINT NOT NULL DEFAULT 0;
    UPDATE payments SET refunded_kopecks = amount_kopecks WHERE status = 'refunded';
  END IF;
END $$;
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_no_over_refund;
ALTER TABLE payments ADD CONSTRAINT payments_no_over_refund CHECK (refunded_kopecks BETWEEN 0 AND amount_kopecks);
DROP INDEX IF EXISTS refunds_payment_uidx;
CREATE INDEX IF NOT EXISTS refunds_payment_idx ON refunds (payment_id);
`;

export async function migrate(db: Database): Promise<void> {
  await db.transaction(async () => {
    await db.query('SELECT pg_advisory_xact_lock(424242)');
    await db.query(SCHEMA);
  });
}
