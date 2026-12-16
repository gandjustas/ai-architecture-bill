BEGIN;

ALTER TABLE users
  DROP CONSTRAINT users_role_check,
  ADD CONSTRAINT users_role_check CHECK (role IN ('customer', 'manager', 'admin', 'support'));

CREATE INDEX orders_payments ON orders (created_at DESC, id DESC) WHERE payment_id IS NOT NULL;

COMMIT;
