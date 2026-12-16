BEGIN;

CREATE TABLE payments (
    id uuid PRIMARY KEY,
    order_id uuid NOT NULL REFERENCES orders(id),
    method text NOT NULL CHECK (method IN ('card', 'paypal')),
    provider_payment_id text NOT NULL UNIQUE,
    amount_minor bigint NOT NULL CHECK (amount_minor BETWEEN 0 AND 9007199254740991),
    paid_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    idempotency_key text,
    UNIQUE (order_id, idempotency_key)
);

INSERT INTO payments (id, order_id, method, provider_payment_id, amount_minor, paid_at)
SELECT id, id, payment_method, payment_reference, total_minor, paid_at
FROM orders WHERE paid_at IS NOT NULL;

CREATE INDEX payments_order_paid_at_idx ON payments (order_id, paid_at DESC, id DESC);
CREATE INDEX payments_paid_at_idx ON payments (paid_at DESC, id DESC);

ALTER TABLE refunds ADD COLUMN payment_id uuid REFERENCES payments(id);
UPDATE refunds SET payment_id = order_id;
ALTER TABLE refunds DROP COLUMN order_id;
ALTER TABLE refunds ADD PRIMARY KEY (payment_id);

DROP INDEX orders_paid_at_idx;

ALTER TABLE orders
    DROP CONSTRAINT order_payment_method_check,
    DROP CONSTRAINT order_payment_state_check,
    DROP COLUMN payment_method,
    DROP COLUMN payment_reference,
    ADD CONSTRAINT order_payment_state_check CHECK (
        (status <> 'pending' OR paid_at IS NULL)
        AND (status NOT IN ('paid', 'delivered') OR paid_at IS NOT NULL)
    );

COMMIT;
