BEGIN;

ALTER TABLE orders
  ALTER COLUMN payment_id TYPE text USING payment_id::text,
  ADD COLUMN payment_method text CHECK (payment_method IN ('card', 'paypal'));

UPDATE orders SET payment_method = 'card' WHERE status = 'paid';

ALTER TABLE orders ADD CHECK ((status = 'paid') = (payment_method IS NOT NULL));

COMMIT;
