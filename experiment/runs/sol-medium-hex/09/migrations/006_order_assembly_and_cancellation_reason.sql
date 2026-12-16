BEGIN;

ALTER TABLE orders
    ADD COLUMN assembly_started boolean NOT NULL DEFAULT false,
    ADD COLUMN cancellation_reason text;

UPDATE orders SET assembly_started = true WHERE status = 'delivered';

ALTER TABLE orders
    ADD CONSTRAINT orders_assembly_state_check CHECK (
        (status <> 'delivered' OR assembly_started)
        AND (status <> 'cancelled' OR NOT assembly_started)
    ),
    ADD CONSTRAINT orders_cancellation_reason_check CHECK (
        cancellation_reason IS NULL OR (status = 'cancelled' AND cancellation_reason <> '')
    );

COMMIT;
