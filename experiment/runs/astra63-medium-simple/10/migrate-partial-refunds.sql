BEGIN;

ALTER TABLE orders
    ADD COLUMN refunded_minor bigint NOT NULL DEFAULT 0,
    ADD CHECK (refunded_minor >= 0 AND paid_minor + refunded_minor <= total_minor);
ALTER TABLE order_items
    ADD COLUMN returned_quantity integer NOT NULL DEFAULT 0,
    ADD CHECK (returned_quantity BETWEEN 0 AND quantity);
ALTER TABLE payments ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();

CREATE TABLE refunds (
    id serial PRIMARY KEY,
    order_id integer NOT NULL REFERENCES orders(id),
    reason text NOT NULL,
    amount_minor bigint NOT NULL CHECK (amount_minor >= 0),
    items jsonb NOT NULL
);

CREATE TABLE payment_refunds (
    refund_id integer NOT NULL REFERENCES refunds(id),
    payment_id text NOT NULL REFERENCES payments(id),
    provider_refund_id text NOT NULL UNIQUE,
    amount_minor bigint NOT NULL CHECK (amount_minor > 0),
    PRIMARY KEY (payment_id, refund_id)
);

-- Раньше деньги и товары возвращались только при отмене, сразу целиком.
UPDATE order_items SET returned_quantity = quantity
WHERE order_id IN (SELECT id FROM orders WHERE status = 'cancelled');

INSERT INTO refunds (order_id, reason, amount_minor, items)
SELECT o.id, coalesce(o.cancellation_reason, 'Отмена заказа'), sum(p.amount_minor),
       (SELECT jsonb_agg(jsonb_build_object('product_id', i.product_id, 'quantity', i.quantity))
        FROM order_items i WHERE i.order_id = o.id)
FROM orders o JOIN payments p ON p.order_id = o.id
WHERE p.refund_id IS NOT NULL GROUP BY o.id;

INSERT INTO payment_refunds (refund_id, payment_id, provider_refund_id, amount_minor)
SELECT r.id, p.id, p.refund_id, p.amount_minor
FROM payments p JOIN refunds r ON r.order_id = p.order_id WHERE p.refund_id IS NOT NULL;

UPDATE orders o SET refunded_minor = r.amount_minor FROM refunds r WHERE o.id = r.order_id;
ALTER TABLE payments DROP COLUMN refund_id;

COMMIT;
