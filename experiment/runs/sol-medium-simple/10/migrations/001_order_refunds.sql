BEGIN;

ALTER TABLE orders
    DROP CONSTRAINT orders_status_check,
    ADD CONSTRAINT orders_status_check CHECK (status IN ('pending', 'paid', 'delivered', 'cancelled')),
    ADD COLUMN payment_method text CHECK (payment_method IN ('card', 'paypal')),
    ADD COLUMN payment_reference text,
    ADD CONSTRAINT orders_payment_pair_check CHECK ((payment_method IS NULL) = (payment_reference IS NULL));

CREATE TABLE refunds (
    order_id integer PRIMARY KEY REFERENCES orders(id),
    provider_reference text NOT NULL,
    amount_kopecks numeric NOT NULL CHECK (amount_kopecks >= 0),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE notifications (
    order_id integer PRIMARY KEY REFERENCES orders(id),
    user_id integer NOT NULL REFERENCES users(id),
    message text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

COMMIT;
