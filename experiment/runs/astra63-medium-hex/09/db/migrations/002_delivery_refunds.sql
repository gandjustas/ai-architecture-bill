BEGIN;
ALTER TABLE orders DROP CONSTRAINT orders_status_check;
ALTER TABLE orders ADD CONSTRAINT orders_status_check
  CHECK (status IN ('pending','paid','delivered','cancelled'));
CREATE TABLE refunds (
  order_id uuid PRIMARY KEY REFERENCES payments(order_id),
  reference text UNIQUE NOT NULL,
  refunded_at timestamptz NOT NULL DEFAULT now()
);
COMMIT;
