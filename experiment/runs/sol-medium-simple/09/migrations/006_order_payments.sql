BEGIN;

CREATE TABLE payments (
    id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    order_id integer NOT NULL REFERENCES orders(id),
    method text CHECK (method IN ('card', 'paypal')),
    provider_reference text UNIQUE,
    amount_kopecks numeric NOT NULL CHECK (amount_kopecks >= 0),
    CHECK ((method IS NULL) = (provider_reference IS NULL))
);

CREATE INDEX payments_order_id_idx ON payments(order_id);

INSERT INTO payments (order_id, method, provider_reference, amount_kopecks)
SELECT o.id, o.payment_method, o.payment_reference,
       COALESCE(r.amount_kopecks, sum(i.price_kopecks::bigint * i.quantity) - o.discount_kopecks)
FROM orders o JOIN order_items i ON i.order_id = o.id
LEFT JOIN refunds r ON r.order_id = o.id
WHERE o.status IN ('paid', 'delivered') OR r.order_id IS NOT NULL
GROUP BY o.id, r.order_id;

ALTER TABLE refunds ADD COLUMN payment_id integer REFERENCES payments(id);
UPDATE refunds r SET payment_id = p.id FROM payments p WHERE p.order_id = r.order_id;
ALTER TABLE refunds DROP COLUMN order_id;
ALTER TABLE refunds ADD PRIMARY KEY (payment_id);

ALTER TABLE orders
    DROP CONSTRAINT orders_payment_pair_check,
    DROP COLUMN payment_method,
    DROP COLUMN payment_reference;

COMMIT;
