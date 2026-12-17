-- 002: поддержка второго способа оплаты (PayPal) в таблице payments.
ALTER TABLE payments
    ADD COLUMN IF NOT EXISTS method TEXT NOT NULL DEFAULT 'card'
        CHECK (method IN ('card', 'paypal'));

ALTER TABLE payments
    ADD COLUMN IF NOT EXISTS payer_account TEXT;

COMMENT ON COLUMN payments.method IS 'Способ оплаты: card или paypal';
COMMENT ON COLUMN payments.payer_account IS 'Аккаунт плательщика (для PayPal — email)';
