BEGIN;

-- Find the original unnamed check by the columns it constrains.
DO $$
DECLARE
    payment_check text;
BEGIN
    SELECT c.conname INTO STRICT payment_check
    FROM pg_constraint c
    JOIN pg_attribute status_column
      ON status_column.attrelid = c.conrelid AND status_column.attname = 'status'
    JOIN pg_attribute reference_column
      ON reference_column.attrelid = c.conrelid AND reference_column.attname = 'payment_reference'
    WHERE c.conrelid = 'orders'::regclass
      AND c.contype = 'c'
      AND cardinality(c.conkey) = 2
      AND c.conkey @> ARRAY[status_column.attnum, reference_column.attnum];

    EXECUTE format('ALTER TABLE orders DROP CONSTRAINT %I', payment_check);
END;
$$;

ALTER TABLE orders
    DROP CONSTRAINT orders_status_check,
    DROP CONSTRAINT orders_payment_method_check,
    ADD COLUMN refund_reference text UNIQUE,
    ADD CONSTRAINT orders_status_check CHECK (status IN ('pending', 'paid', 'delivered', 'cancelled')),
    ADD CONSTRAINT orders_payment_state_check CHECK (
        (payment_method IS NULL OR payment_method IN ('card', 'paypal'))
        AND ((payment_method IS NULL) = (payment_reference IS NULL))
        AND ((status IN ('paid', 'delivered') OR refund_reference IS NOT NULL) = (payment_method IS NOT NULL))
        AND (refund_reference IS NULL OR status = 'cancelled')
    );

CREATE TABLE order_cancellation_notifications (
    order_id uuid PRIMARY KEY REFERENCES orders (id),
    buyer_id uuid NOT NULL REFERENCES users (id),
    message text NOT NULL,
    created_at timestamptz NOT NULL
);

CREATE INDEX order_cancellation_notifications_buyer_idx
    ON order_cancellation_notifications (buyer_id, created_at DESC, order_id DESC);

COMMIT;
