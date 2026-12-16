BEGIN;
ALTER TABLE payments ADD COLUMN method text NOT NULL DEFAULT 'card'
  CHECK (method IN ('card', 'paypal'));
COMMIT;
