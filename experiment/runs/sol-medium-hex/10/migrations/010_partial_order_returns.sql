BEGIN;

ALTER TABLE order_payments
    ADD COLUMN refunded_minor bigint NOT NULL DEFAULT 0 CHECK (refunded_minor BETWEEN 0 AND amount_minor),
    ADD COLUMN refund_reason text;

UPDATE order_payments p SET refunded_minor = p.amount_minor, refund_reason = o.cancellation_reason
FROM orders o
WHERE o.id = p.order_id AND p.refund_reference IS NOT NULL;

CREATE TABLE order_returns (
    order_id uuid NOT NULL REFERENCES orders (id),
    id uuid NOT NULL,
    items jsonb NOT NULL CHECK (jsonb_typeof(items) = 'array'),
    amount_minor bigint NOT NULL CHECK (amount_minor BETWEEN 0 AND 9007199254740991),
    reason text NOT NULL,
    completed boolean NOT NULL DEFAULT false,
    PRIMARY KEY (order_id, id)
);

CREATE UNIQUE INDEX order_one_incomplete_return_idx ON order_returns (order_id) WHERE NOT completed;

CREATE TABLE order_return_payments (
    order_id uuid NOT NULL,
    return_id uuid NOT NULL,
    payment_id uuid NOT NULL,
    amount_minor bigint NOT NULL CHECK (amount_minor BETWEEN 1 AND 9007199254740991),
    refund_reference text UNIQUE,
    PRIMARY KEY (order_id, return_id, payment_id),
    FOREIGN KEY (order_id, return_id) REFERENCES order_returns (order_id, id),
    FOREIGN KEY (order_id, payment_id) REFERENCES order_payments (order_id, id)
);

COMMIT;
