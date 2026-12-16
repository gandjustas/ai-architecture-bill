BEGIN;

-- В предыдущей схеме имена двух проверок оплаты назначены PostgreSQL.
ALTER TABLE orders
  DROP CONSTRAINT orders_status_check,
  DROP CONSTRAINT orders_check,
  DROP CONSTRAINT orders_check1,
  ADD COLUMN refund_id text UNIQUE,
  ADD COLUMN refunded_at timestamptz,
  ADD CONSTRAINT orders_status_check CHECK (status IN ('pending','paid','cancelled','delivered')),
  ADD CONSTRAINT orders_payment_pair CHECK ((payment_method IS NULL) = (payment_id IS NULL)),
  ADD CONSTRAINT orders_refund_pair CHECK ((refund_id IS NULL) = (refunded_at IS NULL)),
  ADD CONSTRAINT orders_payment_state CHECK (
    (status = 'pending' AND payment_id IS NULL AND refund_id IS NULL)
    OR (status IN ('paid','delivered') AND payment_id IS NOT NULL AND refund_id IS NULL)
    OR (status = 'cancelled' AND (payment_id IS NULL) = (refund_id IS NULL))
  );

COMMIT;
