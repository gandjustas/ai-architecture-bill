BEGIN;

ALTER TABLE orders
    ADD COLUMN paid_minor bigint NOT NULL DEFAULT 0,
    ADD CHECK (paid_minor BETWEEN 0 AND total_minor);

CREATE TABLE payments (
    id text PRIMARY KEY,
    order_id integer NOT NULL REFERENCES orders(id),
    payment_method text CHECK (payment_method IN ('card', 'paypal')),
    amount_minor bigint NOT NULL CHECK (amount_minor > 0),
    refund_id text UNIQUE,
    -- Только у исторических платежей мог отсутствовать способ оплаты.
    CHECK (payment_method IS NOT NULL OR id = order_id::text)
);

CREATE INDEX ON payments (order_id);

-- Раньше шлюзы использовали номер заказа как идентификатор платежа.
INSERT INTO payments (id, order_id, payment_method, amount_minor, refund_id)
SELECT id::text, id, payment_method, total_minor, refund_id
FROM orders
WHERE status IN ('paid', 'delivered') OR refund_id IS NOT NULL;

UPDATE orders SET paid_minor = total_minor WHERE status IN ('paid', 'delivered');
ALTER TABLE orders DROP COLUMN payment_method, DROP COLUMN refund_id;

COMMIT;
