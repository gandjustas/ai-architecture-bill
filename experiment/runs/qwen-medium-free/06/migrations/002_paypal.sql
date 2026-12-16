ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS method TEXT NOT NULL DEFAULT 'card'
    CHECK (method IN ('card', 'paypal'));

ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_status_check;
ALTER TABLE payments ADD CONSTRAINT payments_status_check
  CHECK (status IN ('pending_approval', 'succeeded', 'declined'));

ALTER TABLE payments ALTER COLUMN card_last4 DROP NOT NULL;
ALTER TABLE payments ALTER COLUMN gateway_reference DROP NOT NULL;

ALTER TABLE payments ADD COLUMN IF NOT EXISTS provider_payment_id TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS payer_id TEXT;
