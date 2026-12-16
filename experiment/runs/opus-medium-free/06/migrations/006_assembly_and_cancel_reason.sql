-- Этап сборки заказа и причина отмены.

ALTER TABLE orders
    ADD COLUMN assembly_started_at TIMESTAMPTZ,
    ADD COLUMN assembly_started_by BIGINT REFERENCES users(id),
    ADD COLUMN cancellation_reason TEXT,
    ADD COLUMN cancelled_by BIGINT REFERENCES users(id);

-- Новые отмены обязаны иметь причину (старые строки не проверяются).
ALTER TABLE orders ADD CONSTRAINT orders_cancellation_reason_required
    CHECK (status <> 'cancelled' OR cancellation_reason IS NOT NULL) NOT VALID;

-- После начала сборки отмена невозможна.
ALTER TABLE orders ADD CONSTRAINT orders_no_cancel_after_assembly
    CHECK (NOT (status = 'cancelled' AND assembly_started_at IS NOT NULL));

ALTER TABLE refunds ADD COLUMN reason TEXT;
