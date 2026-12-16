BEGIN;

ALTER TABLE orders
    DROP CONSTRAINT orders_status_check,
    ADD CONSTRAINT orders_status_check CHECK (status IN ('pending', 'paid', 'delivered', 'cancelled')),
    ADD COLUMN payment_method text CHECK (payment_method IN ('card', 'paypal')),
    ADD COLUMN refund_id text UNIQUE;

COMMIT;
