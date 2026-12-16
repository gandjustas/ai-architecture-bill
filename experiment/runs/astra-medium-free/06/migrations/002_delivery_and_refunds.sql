BEGIN;
LOCK TABLE orders IN ACCESS EXCLUSIVE MODE;
-- В прежних версиях PostgreSQL назначал имена проверкам статуса автоматически.
DO $$
DECLARE
  old_check record;
BEGIN
  FOR old_check IN
    SELECT c.conname FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=ANY(c.conkey)
    WHERE c.conrelid='orders'::regclass AND c.contype='c' AND a.attname='status'
      AND EXISTS (
        SELECT 1 FROM pg_attribute p WHERE p.attrelid=c.conrelid
          AND p.attname IN ('payment_ref','payment_method') AND p.attnum=ANY(c.conkey)
      )
  LOOP
    EXECUTE format('ALTER TABLE orders DROP CONSTRAINT %I', old_check.conname);
  END LOOP;
END $$;
ALTER TABLE orders DROP CONSTRAINT orders_status_check,
  ADD COLUMN refund_ref text UNIQUE,
  ADD COLUMN refund_amount_kopecks numeric CHECK (refund_amount_kopecks >= 0),
  ADD CONSTRAINT orders_payment_fields CHECK ((payment_ref IS NULL) = (payment_method IS NULL)),
  ADD CONSTRAINT orders_refund_fields CHECK ((refund_ref IS NULL) = (refund_amount_kopecks IS NULL)),
  ADD CONSTRAINT orders_lifecycle CHECK (
    (status = 'pending' AND payment_ref IS NULL AND refund_ref IS NULL) OR
    (status IN ('paid','delivered') AND payment_ref IS NOT NULL AND refund_ref IS NULL) OR
    (status = 'cancelled' AND (payment_ref IS NULL) = (refund_ref IS NULL))
  );
CREATE TABLE cancellation_notifications (
  order_id integer PRIMARY KEY REFERENCES orders(id),
  recipient_email text NOT NULL,
  message text NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now()
);
COMMIT;
