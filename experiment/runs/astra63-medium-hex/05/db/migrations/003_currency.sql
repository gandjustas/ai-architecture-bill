BEGIN;
ALTER TABLE products ADD COLUMN currency text NOT NULL DEFAULT 'RUB'
  CHECK (currency IN ('RUB','USD','EUR'));
ALTER TABLE orders ADD COLUMN currency text NOT NULL DEFAULT 'RUB'
  CHECK (currency IN ('RUB','USD','EUR')),
  ADD UNIQUE (id,total,currency);
ALTER TABLE payments ADD COLUMN currency text NOT NULL DEFAULT 'RUB',
  DROP CONSTRAINT payments_order_id_fkey,
  ADD FOREIGN KEY (order_id,amount,currency) REFERENCES orders(id,total,currency),
  ADD UNIQUE (order_id,currency);
ALTER TABLE refunds ADD COLUMN currency text NOT NULL DEFAULT 'RUB',
  DROP CONSTRAINT refunds_order_id_fkey,
  ADD FOREIGN KEY (order_id,currency) REFERENCES payments(order_id,currency);
ALTER TABLE orders ALTER COLUMN currency DROP DEFAULT;
ALTER TABLE payments ALTER COLUMN currency DROP DEFAULT;
ALTER TABLE refunds ALTER COLUMN currency DROP DEFAULT;
COMMIT;
