BEGIN;

LOCK TABLE orders IN ACCESS EXCLUSIVE MODE;

CREATE TABLE payments (
  payment_id text PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders,
  payment_method text NOT NULL CHECK (payment_method IN ('card','paypal')),
  amount_kopecks bigint NOT NULL CHECK (amount_kopecks BETWEEN 1 AND 9007199254740991),
  paid_at timestamptz DEFAULT clock_timestamp(),
  refund_id text UNIQUE,
  refunded_at timestamptz,
  CHECK ((refund_id IS NULL) = (refunded_at IS NULL))
);
CREATE INDEX payments_order ON payments (order_id);
CREATE INDEX payments_recent ON payments (paid_at DESC NULLS LAST, payment_id DESC);

-- Историческое время оплаты неизвестно.
INSERT INTO payments(payment_id, order_id, payment_method, amount_kopecks, paid_at, refund_id, refunded_at)
SELECT payment_id, id, payment_method, total_kopecks, NULL, refund_id, refunded_at
FROM orders WHERE payment_id IS NOT NULL;

ALTER TABLE orders
  DROP COLUMN payment_method,
  DROP COLUMN payment_id,
  DROP COLUMN refund_id,
  DROP COLUMN refunded_at;

COMMIT;
