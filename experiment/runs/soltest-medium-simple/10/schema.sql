DO $$
DECLARE
  money_column record;
BEGIN
  FOR money_column IN
    SELECT * FROM (VALUES
      ('products', 'price_kopecks', 'price_minor'),
      ('orders', 'total_kopecks', 'total_minor'),
      ('paypal_orders', 'amount_kopecks', 'amount_minor'),
      ('refunds', 'amount_kopecks', 'amount_minor'),
      ('order_items', 'price_kopecks', 'price_minor')
    ) AS columns(table_name, old_name, new_name)
  LOOP
    IF EXISTS (
      SELECT 1 FROM pg_attribute
      WHERE attrelid = to_regclass(format('%I.%I', current_schema(), money_column.table_name))
        AND attname = money_column.old_name AND NOT attisdropped
    ) THEN
      EXECUTE format('ALTER TABLE %I.%I RENAME COLUMN %I TO %I',
        current_schema(), money_column.table_name, money_column.old_name, money_column.new_name);
    END IF;
  END LOOP;
END $$;

CREATE TABLE IF NOT EXISTS users (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email text UNIQUE NOT NULL,
  password_hash text NOT NULL,
  role text NOT NULL DEFAULT 'customer'
    CONSTRAINT users_role_valid CHECK (role IN ('customer', 'manager', 'admin', 'support'))
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conrelid = 'users'::regclass AND conname = 'users_role_valid'
  ) THEN
    ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check,
      ADD CONSTRAINT users_role_valid CHECK (role IN ('customer', 'manager', 'admin', 'support'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS sessions (
  token_hash text PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '7 days'
);

CREATE TABLE IF NOT EXISTS products (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name text NOT NULL,
  price_minor integer NOT NULL CHECK (price_minor >= 0),
  stock integer NOT NULL CHECK (stock >= 0)
);

CREATE TABLE IF NOT EXISTS cart_items (
  user_id integer NOT NULL REFERENCES users(id),
  product_id integer NOT NULL REFERENCES products(id),
  quantity integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (user_id, product_id)
);

CREATE TABLE IF NOT EXISTS orders (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id),
  status text NOT NULL DEFAULT 'pending'
    CONSTRAINT orders_status_valid CHECK (status IN ('pending', 'paid', 'cancelled', 'delivered')),
  total_minor bigint NOT NULL CHECK (total_minor BETWEEN 0 AND 9007199254740991),
  created_at timestamptz NOT NULL DEFAULT now()
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conrelid = 'orders'::regclass AND conname = 'orders_status_valid'
  ) THEN
    ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check,
      ADD CONSTRAINT orders_status_valid CHECK (status IN ('pending', 'paid', 'cancelled', 'delivered'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS orders_user_id_id_idx ON orders (user_id, id);

CREATE TABLE IF NOT EXISTS paypal_orders (
  order_id integer PRIMARY KEY REFERENCES orders(id),
  paypal_order_id text UNIQUE NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor BETWEEN 0 AND 9007199254740991),
  status text NOT NULL DEFAULT 'CREATED' CHECK (status IN ('CREATED', 'APPROVED', 'COMPLETED'))
);

CREATE TABLE IF NOT EXISTS refunds (
  order_id integer PRIMARY KEY REFERENCES orders(id),
  provider text NOT NULL CHECK (provider IN ('card', 'paypal')),
  amount_minor bigint NOT NULL CHECK (amount_minor BETWEEN 0 AND 9007199254740991),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cancellation_notifications (
  order_id integer PRIMARY KEY REFERENCES orders(id),
  recipient text NOT NULL,
  message text NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS order_items (
  order_id integer NOT NULL REFERENCES orders(id),
  product_id integer NOT NULL REFERENCES products(id),
  name text NOT NULL,
  price_minor integer NOT NULL CHECK (price_minor >= 0),
  quantity integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (order_id, product_id)
);

ALTER TABLE products ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'RUB'
  CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE users ADD COLUMN IF NOT EXISTS region text;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_region text;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_address text;
CREATE INDEX IF NOT EXISTS orders_delivery_region_id_idx ON orders (delivery_region, id);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'RUB'
  CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE orders ADD COLUMN IF NOT EXISTS assembly_started boolean NOT NULL DEFAULT false;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_minor bigint NOT NULL DEFAULT 0
  CHECK (discount_minor BETWEEN 0 AND LEAST(total_minor, 9007199254740991 - total_minor));
ALTER TABLE orders ADD COLUMN IF NOT EXISTS promo_code text CHECK (promo_code = 'SALE20');
ALTER TABLE paypal_orders ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'RUB'
  CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'RUB'
  CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS reason text;

DO $$
BEGIN
  IF to_regclass(format('%I.card_payments', current_schema())) IS NULL THEN
    CREATE TABLE card_payments (
      order_id integer PRIMARY KEY REFERENCES orders(id),
      amount_minor bigint NOT NULL CHECK (amount_minor BETWEEN 0 AND 9007199254740991),
      currency text NOT NULL CHECK (currency IN ('RUB', 'USD', 'EUR'))
    );
    INSERT INTO card_payments (order_id, amount_minor, currency)
      SELECT o.id, o.total_minor, o.currency FROM orders o
      LEFT JOIN refunds r ON r.order_id = o.id
      WHERE (o.status IN ('paid', 'delivered') OR r.provider = 'card')
        AND NOT EXISTS (
          SELECT 1 FROM paypal_orders p WHERE p.order_id = o.id AND p.status = 'COMPLETED'
        );
  END IF;
END $$;

ALTER TABLE card_payments ADD COLUMN IF NOT EXISTS id bigint GENERATED ALWAYS AS IDENTITY;
ALTER TABLE paypal_orders DROP CONSTRAINT IF EXISTS paypal_orders_pkey;
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS payment_id text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conrelid = 'card_payments'::regclass
      AND conname = 'card_payments_id_pkey'
  ) THEN
    ALTER TABLE card_payments DROP CONSTRAINT card_payments_pkey,
      ADD CONSTRAINT card_payments_id_pkey PRIMARY KEY (id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conrelid = 'refunds'::regclass
      AND conname IN ('refunds_payment_pkey', 'refunds_id_pkey')
  ) THEN
    UPDATE refunds r SET payment_id = c.id::text FROM card_payments c
      WHERE r.provider = 'card' AND r.order_id = c.order_id;
    UPDATE refunds r SET payment_id = p.paypal_order_id FROM paypal_orders p
      WHERE r.provider = 'paypal' AND r.order_id = p.order_id AND p.status = 'COMPLETED';
    ALTER TABLE refunds DROP CONSTRAINT refunds_pkey,
      ADD CONSTRAINT refunds_payment_pkey PRIMARY KEY (provider, payment_id);
  END IF;
END $$;

ALTER TABLE order_items ADD COLUMN IF NOT EXISTS returned_quantity integer NOT NULL DEFAULT 0
  CHECK (returned_quantity BETWEEN 0 AND quantity);
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS id bigint GENERATED ALWAYS AS IDENTITY;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conrelid = 'refunds'::regclass AND conname = 'refunds_id_pkey'
  ) THEN
    ALTER TABLE refunds DROP CONSTRAINT refunds_payment_pkey,
      ADD CONSTRAINT refunds_id_pkey PRIMARY KEY (id);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS card_payments_order_id_idx ON card_payments (order_id);
CREATE INDEX IF NOT EXISTS paypal_orders_order_id_idx ON paypal_orders (order_id);
CREATE INDEX IF NOT EXISTS refunds_order_id_idx ON refunds (order_id);
CREATE INDEX IF NOT EXISTS refunds_payment_idx ON refunds (provider, payment_id);

CREATE OR REPLACE VIEW order_payments AS
  SELECT order_id, id::text AS payment_id, 'card' AS provider, amount_minor, currency, 'COMPLETED' AS status
    FROM card_payments
  UNION ALL
  SELECT order_id, paypal_order_id, 'paypal', amount_minor, currency, status FROM paypal_orders;
