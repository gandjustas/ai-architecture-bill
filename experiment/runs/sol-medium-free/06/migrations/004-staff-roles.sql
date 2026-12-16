BEGIN;

ALTER TABLE users
    DROP CONSTRAINT users_role_check,
    ADD CONSTRAINT users_role_check CHECK (role IN ('customer', 'manager', 'admin', 'support'));

CREATE INDEX orders_paid_at_idx ON orders (paid_at DESC, id DESC) WHERE paid_at IS NOT NULL;

COMMIT;
