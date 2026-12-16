BEGIN;
ALTER TABLE orders ADD COLUMN assembly_started boolean NOT NULL DEFAULT false,
  ADD CHECK (status <> 'cancelled' OR NOT assembly_started);

ALTER TABLE refunds ADD COLUMN reason text;
-- Historical refunds predate the reason field. Enforce it on new writes.
ALTER TABLE refunds ADD CONSTRAINT refunds_reason_required
  CHECK (reason IS NOT NULL AND btrim(reason) <> '') NOT VALID;
COMMIT;
