ALTER TABLE orders
    ADD COLUMN assembly_started boolean NOT NULL DEFAULT false,
    ADD COLUMN cancellation_reason text;
