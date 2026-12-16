BEGIN;

CREATE TABLE order_payments (
    order_id uuid NOT NULL REFERENCES orders (id),
    id uuid NOT NULL,
    amount_minor bigint NOT NULL CHECK (amount_minor BETWEEN 0 AND 9007199254740991),
    method text NOT NULL CHECK (method IN ('card', 'paypal')),
    payment_reference text NOT NULL UNIQUE,
    refund_reference text UNIQUE,
    PRIMARY KEY (order_id, id)
);

INSERT INTO order_payments (order_id, id, amount_minor, method, payment_reference, refund_reference)
SELECT id, id, total_minor, payment_method, payment_reference, refund_reference
FROM orders
WHERE payment_reference IS NOT NULL;

ALTER TABLE orders
    DROP CONSTRAINT orders_payment_state_check,
    DROP CONSTRAINT orders_status_check,
    DROP CONSTRAINT orders_assembly_state_check,
    DROP CONSTRAINT orders_cancellation_reason_check,
    DROP COLUMN payment_method,
    DROP COLUMN payment_reference,
    DROP COLUMN refund_reference,
    ADD CONSTRAINT orders_status_check CHECK (status IN ('pending', 'paid', 'delivered', 'cancelling', 'cancelled')),
    ADD CONSTRAINT orders_assembly_state_check CHECK (
        (status <> 'delivered' OR assembly_started)
        AND (status NOT IN ('cancelling', 'cancelled') OR NOT assembly_started)
    ),
    ADD CONSTRAINT orders_cancellation_reason_check CHECK (
        (status <> 'cancelling' OR cancellation_reason IS NOT NULL)
        AND (cancellation_reason IS NULL OR (status IN ('cancelling', 'cancelled') AND cancellation_reason <> ''))
    );

COMMIT;
