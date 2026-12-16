BEGIN;
ALTER TABLE orders
  ADD COLUMN assembly_started boolean NOT NULL DEFAULT false CHECK (NOT assembly_started OR status <> 'cancelled'),
  ADD COLUMN cancellation_reason text CHECK (status = 'cancelled' AND btrim(cancellation_reason) <> '' OR cancellation_reason IS NULL);
UPDATE orders SET assembly_started=true WHERE status='delivered';
COMMIT;
