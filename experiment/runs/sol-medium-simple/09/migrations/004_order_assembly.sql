BEGIN;

ALTER TABLE orders ADD COLUMN assembly_started boolean NOT NULL DEFAULT false;
ALTER TABLE refunds ADD COLUMN reason text;

COMMIT;
