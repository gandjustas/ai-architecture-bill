BEGIN;

ALTER TABLE orders ADD COLUMN payment_method text;

UPDATE orders SET payment_method = 'card' WHERE status = 'paid';

ALTER TABLE orders ADD CONSTRAINT orders_payment_method_check CHECK (
    (status = 'paid') = (payment_method IS NOT NULL)
    AND (payment_method IS NULL OR payment_method IN ('card', 'paypal'))
);

COMMIT;
