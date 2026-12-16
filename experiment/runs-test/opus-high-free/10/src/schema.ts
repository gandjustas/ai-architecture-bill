import { Pool } from 'pg';

const V1_INITIAL = `
CREATE TABLE IF NOT EXISTS users (
  id            BIGSERIAL PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'customer' CHECK (role IN ('customer', 'admin')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS products (
  id             BIGSERIAL PRIMARY KEY,
  name           TEXT NOT NULL,
  description    TEXT NOT NULL DEFAULT '',
  price_kopecks  BIGINT NOT NULL CHECK (price_kopecks >= 0),
  stock          INTEGER NOT NULL CHECK (stock >= 0),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cart_items (
  user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id BIGINT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  quantity   INTEGER NOT NULL CHECK (quantity > 0),
  added_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, product_id)
);

CREATE TABLE IF NOT EXISTS orders (
  id            BIGSERIAL PRIMARY KEY,
  user_id       BIGINT NOT NULL REFERENCES users(id),
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'cancelled')),
  total_kopecks BIGINT NOT NULL CHECK (total_kopecks >= 0),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  paid_at       TIMESTAMPTZ,
  cancelled_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS orders_user_id_idx ON orders(user_id);

CREATE TABLE IF NOT EXISTS order_items (
  order_id      BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id    BIGINT NOT NULL REFERENCES products(id),
  product_name  TEXT NOT NULL,
  quantity      INTEGER NOT NULL CHECK (quantity > 0),
  price_kopecks BIGINT NOT NULL CHECK (price_kopecks >= 0),
  PRIMARY KEY (order_id, product_id)
);

CREATE TABLE IF NOT EXISTS payments (
  id              BIGSERIAL PRIMARY KEY,
  order_id        BIGINT NOT NULL REFERENCES orders(id),
  amount_kopecks  BIGINT NOT NULL CHECK (amount_kopecks >= 0),
  status          TEXT NOT NULL CHECK (status IN ('succeeded', 'declined')),
  card_last4      TEXT NOT NULL,
  transaction_id  TEXT,
  decline_reason  TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS payments_order_id_idx ON payments(order_id);
-- At most one successful payment per order.
CREATE UNIQUE INDEX IF NOT EXISTS payments_one_success_per_order
  ON payments(order_id) WHERE status = 'succeeded';
`;

// Version 2: PayPal as a second payment method. A payment can now be pending (PayPal
// checkout waiting for the buyer's approval) or voided (abandoned because the order was
// paid another way or cancelled).
const V2_PAYPAL = `
ALTER TABLE payments ADD COLUMN IF NOT EXISTS method TEXT NOT NULL DEFAULT 'card';
ALTER TABLE payments ALTER COLUMN method DROP DEFAULT;
ALTER TABLE payments ALTER COLUMN card_last4 DROP NOT NULL;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS provider_order_id TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS approve_url TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS payer_email TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_status_check;
ALTER TABLE payments ADD CONSTRAINT payments_status_check
  CHECK (status IN ('pending', 'succeeded', 'declined', 'voided'));
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_method_check;
ALTER TABLE payments ADD CONSTRAINT payments_method_check CHECK (method IN ('card', 'paypal'));
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_method_fields_check;
ALTER TABLE payments ADD CONSTRAINT payments_method_fields_check CHECK (
  (method = 'card' AND card_last4 IS NOT NULL AND status IN ('succeeded', 'declined'))
  OR (method = 'paypal' AND provider_order_id IS NOT NULL)
);

-- At most one PayPal checkout waiting for approval per order.
CREATE UNIQUE INDEX IF NOT EXISTS payments_one_pending_per_order
  ON payments(order_id) WHERE status = 'pending';
CREATE UNIQUE INDEX IF NOT EXISTS payments_provider_order_id_key
  ON payments(provider_order_id) WHERE provider_order_id IS NOT NULL;
`;

// Version 3: delivery, cancellation of paid orders with refunds, customer notifications.
const V3_REFUNDS = `
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ;
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
ALTER TABLE orders ADD CONSTRAINT orders_status_check
  CHECK (status IN ('pending', 'paid', 'delivered', 'cancelled'));

CREATE TABLE IF NOT EXISTS refunds (
  id                 BIGSERIAL PRIMARY KEY,
  order_id           BIGINT NOT NULL REFERENCES orders(id),
  payment_id         BIGINT NOT NULL REFERENCES payments(id),
  method             TEXT NOT NULL CHECK (method IN ('card', 'paypal')),
  amount_kopecks     BIGINT NOT NULL CHECK (amount_kopecks >= 0),
  status             TEXT NOT NULL CHECK (status IN ('succeeded', 'failed')),
  provider_refund_id TEXT,
  failure_reason     TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS refunds_order_id_idx ON refunds(order_id);
-- A payment is refunded at most once.
CREATE UNIQUE INDEX IF NOT EXISTS refunds_one_success_per_payment
  ON refunds(payment_id) WHERE status = 'succeeded';

-- Transactional outbox: written in the same transaction as the change it reports,
-- delivered afterwards and retried until sent.
CREATE TABLE IF NOT EXISTS notifications (
  id          BIGSERIAL PRIMARY KEY,
  user_id     BIGINT NOT NULL REFERENCES users(id),
  order_id    BIGINT REFERENCES orders(id),
  kind        TEXT NOT NULL,
  recipient   TEXT NOT NULL,
  subject     TEXT NOT NULL,
  body        TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
  attempts    INTEGER NOT NULL DEFAULT 0,
  last_error  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at     TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS notifications_pending_idx ON notifications(id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS notifications_user_id_idx ON notifications(user_id);
`;

// Version 4: multi-currency. Amounts are integers in minor units of their currency, so the
// *_kopecks columns become *_minor. Existing data was all in roubles.
// Composite foreign keys (order_id, currency) make the database itself guarantee that a
// payment and a refund are always in the currency of their order.
const V4_CURRENCY = `
ALTER TABLE products RENAME COLUMN price_kopecks TO price_minor;
ALTER TABLE products ADD COLUMN currency TEXT NOT NULL DEFAULT 'RUB'
  CONSTRAINT products_currency_check CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE products ALTER COLUMN currency DROP DEFAULT;
ALTER TABLE products RENAME CONSTRAINT products_price_kopecks_check TO products_price_minor_check;

ALTER TABLE orders RENAME COLUMN total_kopecks TO total_minor;
ALTER TABLE orders ADD COLUMN currency TEXT NOT NULL DEFAULT 'RUB'
  CONSTRAINT orders_currency_check CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE orders ALTER COLUMN currency DROP DEFAULT;
ALTER TABLE orders ADD CONSTRAINT orders_id_currency_key UNIQUE (id, currency);

ALTER TABLE order_items RENAME COLUMN price_kopecks TO price_minor;

ALTER TABLE payments RENAME COLUMN amount_kopecks TO amount_minor;
ALTER TABLE payments ADD COLUMN currency TEXT;
UPDATE payments p SET currency = o.currency FROM orders o WHERE o.id = p.order_id;
ALTER TABLE payments ALTER COLUMN currency SET NOT NULL;
ALTER TABLE payments ADD CONSTRAINT payments_order_currency_fkey
  FOREIGN KEY (order_id, currency) REFERENCES orders(id, currency);

ALTER TABLE refunds RENAME COLUMN amount_kopecks TO amount_minor;
ALTER TABLE refunds ADD COLUMN currency TEXT;
UPDATE refunds r SET currency = o.currency FROM orders o WHERE o.id = r.order_id;
ALTER TABLE refunds ALTER COLUMN currency SET NOT NULL;
ALTER TABLE refunds ADD CONSTRAINT refunds_order_currency_fkey
  FOREIGN KEY (order_id, currency) REFERENCES orders(id, currency);
`;

// Version 5: manager and support roles.
const V5_STAFF_ROLES = `
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check
  CHECK (role IN ('customer', 'manager', 'support', 'admin'));
`;

// Version 6: assembly stage and cancellation reasons.
// The reason checks are NOT VALID: they apply to new rows only, because orders and refunds
// cancelled before this version have no recorded reason.
const V6_ASSEMBLY_AND_REASONS = `
ALTER TABLE orders ADD COLUMN assembly_started_at TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN cancellation_reason TEXT;
ALTER TABLE orders ADD COLUMN cancelled_by BIGINT REFERENCES users(id);
ALTER TABLE orders ADD CONSTRAINT orders_cancellation_reason_check
  CHECK (status <> 'cancelled' OR cancellation_reason IS NOT NULL) NOT VALID;

ALTER TABLE refunds ADD COLUMN reason TEXT;
ALTER TABLE refunds ADD CONSTRAINT refunds_reason_check CHECK (reason IS NOT NULL) NOT VALID;
`;

// Version 7: order discounts. total_minor keeps meaning "what the customer pays" (now after
// discount); subtotal_minor is the sum of the lines. Existing orders had no discount.
const V7_DISCOUNTS = `
ALTER TABLE orders ADD COLUMN subtotal_minor BIGINT;
UPDATE orders SET subtotal_minor = total_minor;
ALTER TABLE orders ALTER COLUMN subtotal_minor SET NOT NULL;
ALTER TABLE orders ADD COLUMN discount_minor BIGINT NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN discount_type TEXT CHECK (discount_type IN ('volume', 'promo'));
ALTER TABLE orders ADD COLUMN discount_percent INTEGER CHECK (discount_percent BETWEEN 1 AND 100);
ALTER TABLE orders ADD COLUMN promo_code TEXT;
ALTER TABLE orders ADD CONSTRAINT orders_discount_check CHECK (
  discount_minor >= 0
  AND discount_minor * 2 <= subtotal_minor          -- never more than 50% of the subtotal
  AND total_minor = subtotal_minor - discount_minor
  AND (discount_minor = 0) = (discount_type IS NULL)
  AND (discount_type IS NULL) = (discount_percent IS NULL)
);
`;

// Version 8: partial payments. An order may have several successful payments (by card and
// by PayPal); paid_minor is their sum, kept up to date under the order lock. The database
// itself refuses an overpayment and a "paid" order whose payments do not cover the total.
// cancellation_requested_at marks a cancellation whose refunds have only partly gone
// through; the order is frozen until the cancellation is retried and completes.
const V8_PARTIAL_PAYMENTS = `
DROP INDEX IF EXISTS payments_one_success_per_order;
ALTER TABLE payments ADD CONSTRAINT payments_amount_positive_check CHECK (amount_minor > 0) NOT VALID;

ALTER TABLE orders ADD COLUMN paid_minor BIGINT NOT NULL DEFAULT 0;
UPDATE orders o SET paid_minor = s.total
  FROM (SELECT order_id, SUM(amount_minor) AS total FROM payments WHERE status = 'succeeded' GROUP BY order_id) s
  WHERE s.order_id = o.id;
ALTER TABLE orders ADD CONSTRAINT orders_no_overpayment_check CHECK (paid_minor BETWEEN 0 AND total_minor);
ALTER TABLE orders ADD CONSTRAINT orders_paid_in_full_check
  CHECK (status NOT IN ('paid', 'delivered') OR paid_minor = total_minor);
ALTER TABLE orders ADD COLUMN cancellation_requested_at TIMESTAMPTZ;
`;

// Version 9: regions. Users get a region (staff see and handle orders of their region only),
// orders get a delivery address and its region. Orders placed before this version have no
// address: they are flagged legacy_without_address (so they can still be paid, cancelled and
// so on) and stay out of every staff member's region until an address is set for them.
// Every other order must have an address whose region is its delivery region.
const V9_REGIONS = `
CREATE TABLE regions (
  code TEXT PRIMARY KEY CHECK (code ~ '^[A-Z]{2}-[A-Z0-9]{1,3}$'),
  name TEXT NOT NULL
);
INSERT INTO regions (code, name) VALUES
  ('RU-MOW', 'Москва'),
  ('RU-MOS', 'Московская область'),
  ('RU-SPE', 'Санкт-Петербург'),
  ('RU-LEN', 'Ленинградская область'),
  ('RU-NVS', 'Новосибирская область'),
  ('RU-SVE', 'Свердловская область'),
  ('RU-TA', 'Республика Татарстан'),
  ('RU-KDA', 'Краснодарский край');

ALTER TABLE users ADD COLUMN region TEXT REFERENCES regions(code);

ALTER TABLE orders ADD COLUMN delivery_region TEXT REFERENCES regions(code);
ALTER TABLE orders ADD COLUMN delivery_address JSONB;
ALTER TABLE orders ADD COLUMN legacy_without_address BOOLEAN NOT NULL DEFAULT false;
UPDATE orders SET legacy_without_address = true;
ALTER TABLE orders ADD CONSTRAINT orders_delivery_address_check CHECK (
  CASE WHEN delivery_region IS NULL AND delivery_address IS NULL THEN legacy_without_address
       ELSE delivery_address->>'region' IS NOT DISTINCT FROM delivery_region END
);
CREATE INDEX orders_delivery_region_idx ON orders(delivery_region, id);
`;

// Version 10: refunds for part of an order's items, without cancelling it.
//  - item_refunds: one refund of some items (status: completed, partial = some money still to
//    go back, failed = nothing happened); item_refund_lines: which items and how many.
//  - a payment may now be refunded in several parts: refunds.item_refund_id links a part to
//    its item refund (NULL for cancellation refunds); the one-refund-per-payment index goes.
//  - running totals kept under the order lock, with checks so the database itself refuses
//    to refund more than was paid: payments.refunded_minor <= amount_minor,
//    orders.refunded_minor <= paid_minor, order_items.refunded_quantity <= quantity.
const V10_ITEM_REFUNDS = `
DROP INDEX IF EXISTS refunds_one_success_per_payment;

ALTER TABLE payments ADD COLUMN refunded_minor BIGINT NOT NULL DEFAULT 0;
UPDATE payments p SET refunded_minor = s.total
  FROM (SELECT payment_id, SUM(amount_minor) AS total FROM refunds WHERE status = 'succeeded' GROUP BY payment_id) s
  WHERE s.payment_id = p.id;
ALTER TABLE payments ADD CONSTRAINT payments_refunded_check CHECK (refunded_minor BETWEEN 0 AND amount_minor);

ALTER TABLE orders ADD COLUMN refunded_minor BIGINT NOT NULL DEFAULT 0;
UPDATE orders o SET refunded_minor = s.total
  FROM (SELECT order_id, SUM(amount_minor) AS total FROM refunds WHERE status = 'succeeded' GROUP BY order_id) s
  WHERE s.order_id = o.id;
ALTER TABLE orders ADD CONSTRAINT orders_refunded_check CHECK (refunded_minor BETWEEN 0 AND paid_minor);

ALTER TABLE order_items ADD COLUMN refunded_quantity INTEGER NOT NULL DEFAULT 0;
ALTER TABLE order_items ADD CONSTRAINT order_items_refunded_check CHECK (refunded_quantity BETWEEN 0 AND quantity);

CREATE TABLE item_refunds (
  id            BIGSERIAL PRIMARY KEY,
  order_id      BIGINT NOT NULL,
  currency      TEXT NOT NULL,
  amount_minor  BIGINT NOT NULL CHECK (amount_minor >= 0),
  status        TEXT NOT NULL CHECK (status IN ('completed', 'partial', 'failed')),
  reason        TEXT NOT NULL,
  created_by    BIGINT NOT NULL REFERENCES users(id),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT item_refunds_order_currency_fkey FOREIGN KEY (order_id, currency) REFERENCES orders(id, currency)
);
CREATE INDEX item_refunds_order_id_idx ON item_refunds(order_id);
-- At most one item refund per order may wait for the rest of its money.
CREATE UNIQUE INDEX item_refunds_one_partial_per_order ON item_refunds(order_id) WHERE status = 'partial';

CREATE TABLE item_refund_lines (
  item_refund_id BIGINT NOT NULL REFERENCES item_refunds(id),
  product_id     BIGINT NOT NULL,
  quantity       INTEGER NOT NULL CHECK (quantity > 0),
  amount_minor   BIGINT NOT NULL CHECK (amount_minor >= 0),
  PRIMARY KEY (item_refund_id, product_id)
);

ALTER TABLE refunds ADD COLUMN item_refund_id BIGINT REFERENCES item_refunds(id);
CREATE INDEX refunds_item_refund_id_idx ON refunds(item_refund_id) WHERE item_refund_id IS NOT NULL;
`;

export const MIGRATIONS: ReadonlyArray<{ version: number; sql: string }> = [
  { version: 1, sql: V1_INITIAL },
  { version: 2, sql: V2_PAYPAL },
  { version: 3, sql: V3_REFUNDS },
  { version: 4, sql: V4_CURRENCY },
  { version: 5, sql: V5_STAFF_ROLES },
  { version: 6, sql: V6_ASSEMBLY_AND_REASONS },
  { version: 7, sql: V7_DISCOUNTS },
  { version: 8, sql: V8_PARTIAL_PAYMENTS },
  { version: 9, sql: V9_REGIONS },
  { version: 10, sql: V10_ITEM_REFUNDS },
];

const MIGRATION_LOCK_KEY = 742001;

export async function migrate(pool: Pool): Promise<void> {
  const client = await pool.connect();
  try {
    // Serialize concurrent migrations (several instances starting at once).
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
    try {
      await client.query(
        'CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())',
      );
      const { rows } = await client.query<{ version: number }>('SELECT version FROM schema_migrations');
      const applied = new Set(rows.map((r) => r.version));
      for (const m of MIGRATIONS) {
        if (applied.has(m.version)) continue;
        // Each migration is applied atomically together with its bookkeeping row.
        await client.query('BEGIN');
        try {
          await client.query(m.sql);
          await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [m.version]);
          await client.query('COMMIT');
        } catch (err) {
          await client.query('ROLLBACK');
          throw err;
        }
      }
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]);
    }
  } finally {
    client.release();
  }
}
