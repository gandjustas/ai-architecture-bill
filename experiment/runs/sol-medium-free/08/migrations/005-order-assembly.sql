BEGIN;

ALTER TABLE orders
    ADD COLUMN assembly_started_at timestamptz,
    ADD CONSTRAINT order_assembly_state_check CHECK (status <> 'cancelled' OR assembly_started_at IS NULL);

ALTER TABLE refunds ADD COLUMN reason text;
ALTER TABLE cancellation_notifications ADD COLUMN reason text;

COMMIT;
