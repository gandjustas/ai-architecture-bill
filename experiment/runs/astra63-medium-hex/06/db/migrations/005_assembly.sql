BEGIN;
ALTER TABLE orders ADD COLUMN assembly_started boolean NOT NULL DEFAULT false,
  ADD COLUMN cancellation_reason text CHECK (length(trim(cancellation_reason)) BETWEEN 1 AND 500);
ALTER TABLE refunds ADD COLUMN reason text CHECK (length(trim(reason)) BETWEEN 1 AND 500);
-- Earlier refunds have no recorded reason. Enforce it for new rows only.
ALTER TABLE refunds ADD CONSTRAINT refund_reason_required CHECK (reason IS NOT NULL) NOT VALID;
COMMIT;
