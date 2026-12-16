BEGIN;

ALTER TABLE products
    DROP CONSTRAINT product_inventory_limit,
    ALTER COLUMN stock TYPE bigint,
    ALTER COLUMN reserved TYPE bigint;

ALTER TABLE orders
    DROP CONSTRAINT orders_status_check,
    DROP CONSTRAINT orders_check,
    DROP CONSTRAINT order_payment_method_check,
    ADD COLUMN payment_reference text,
    ADD COLUMN delivered_at timestamptz;

UPDATE orders SET payment_reference =
    CASE payment_method
        WHEN 'card' THEN 'card-charge:' || id::text
        WHEN 'paypal' THEN 'paypal-capture:' || id::text
    END
WHERE status = 'paid';

-- Previously, payment removed units from reserved. Keep paid orders returnable.
UPDATE products p SET reserved = p.reserved + paid.quantity
FROM (
    SELECT i.product_id, sum(i.quantity) AS quantity
    FROM order_items i JOIN orders o ON o.id = i.order_id
    WHERE o.status = 'paid'
    GROUP BY i.product_id
) paid
WHERE p.id = paid.product_id;

ALTER TABLE products
    ADD CONSTRAINT product_inventory_limit CHECK (stock + reserved <= 9007199254740991);

ALTER TABLE orders
    ADD CONSTRAINT orders_status_check CHECK (status IN ('pending', 'paid', 'delivered', 'cancelled')),
    ADD CONSTRAINT order_payment_method_check CHECK (payment_method IN ('card', 'paypal')),
    ADD CONSTRAINT order_payment_state_check CHECK (
        (paid_at IS NULL) = (payment_method IS NULL)
        AND (paid_at IS NULL) = (payment_reference IS NULL)
        AND (status <> 'pending' OR paid_at IS NULL)
        AND (status NOT IN ('paid', 'delivered') OR paid_at IS NOT NULL)
    ),
    ADD CONSTRAINT order_delivery_state_check CHECK ((status = 'delivered') = (delivered_at IS NOT NULL));

CREATE TABLE refunds (
    order_id uuid PRIMARY KEY REFERENCES orders(id),
    provider_refund_id text NOT NULL UNIQUE,
    amount_kopecks bigint NOT NULL CHECK (amount_kopecks BETWEEN 0 AND 9007199254740991),
    created_at timestamptz NOT NULL DEFAULT statement_timestamp()
);

CREATE TABLE cancellation_notifications (
    order_id uuid PRIMARY KEY REFERENCES orders(id),
    message text NOT NULL,
    sent_at timestamptz NOT NULL DEFAULT statement_timestamp()
);

COMMIT;
