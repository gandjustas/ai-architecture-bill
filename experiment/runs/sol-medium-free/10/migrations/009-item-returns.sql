BEGIN;

CREATE TABLE order_returns (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id uuid NOT NULL REFERENCES orders(id),
    amount_minor bigint NOT NULL CHECK (amount_minor BETWEEN 0 AND 9007199254740991),
    reason text,
    idempotency_key text,
    created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    UNIQUE (id, order_id),
    UNIQUE (order_id, idempotency_key)
);

CREATE TABLE order_return_items (
    return_id uuid NOT NULL,
    order_id uuid NOT NULL,
    product_id uuid NOT NULL,
    quantity integer NOT NULL CHECK (quantity > 0),
    amount_minor bigint NOT NULL CHECK (amount_minor BETWEEN 0 AND 9007199254740991),
    PRIMARY KEY (return_id, product_id),
    FOREIGN KEY (return_id, order_id) REFERENCES order_returns(id, order_id),
    FOREIGN KEY (order_id, product_id) REFERENCES order_items(order_id, product_id)
);

CREATE INDEX order_return_items_order_product_idx ON order_return_items (order_id, product_id);

ALTER TABLE refunds
    ADD COLUMN id uuid NOT NULL DEFAULT gen_random_uuid(),
    ADD COLUMN return_id uuid REFERENCES order_returns(id);

ALTER TABLE refunds
    DROP CONSTRAINT refunds_pkey,
    ADD PRIMARY KEY (id),
    ADD UNIQUE (payment_id, return_id);

CREATE UNIQUE INDEX refunds_cancellation_payment_idx ON refunds (payment_id) WHERE return_id IS NULL;

COMMIT;
