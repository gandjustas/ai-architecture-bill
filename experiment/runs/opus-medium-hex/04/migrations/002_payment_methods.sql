-- Второй способ оплаты (PayPal) и двухшаговый жизненный цикл платежа.

ALTER TABLE payments.payments
    ADD COLUMN IF NOT EXISTS method TEXT NOT NULL DEFAULT 'CARD',
    ADD COLUMN IF NOT EXISTS provider_reference TEXT,
    ADD COLUMN IF NOT EXISTS approval_url TEXT,
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;

UPDATE payments.payments SET updated_at = created_at WHERE updated_at IS NULL;

ALTER TABLE payments.payments
    ALTER COLUMN method DROP DEFAULT,
    ALTER COLUMN updated_at SET NOT NULL,
    ALTER COLUMN card_last4 DROP NOT NULL;

ALTER TABLE payments.payments DROP CONSTRAINT IF EXISTS payments_method_check;
ALTER TABLE payments.payments
    ADD CONSTRAINT payments_method_check CHECK (method IN ('CARD', 'PAYPAL'));

ALTER TABLE payments.payments DROP CONSTRAINT IF EXISTS payments_status_check;
ALTER TABLE payments.payments
    ADD CONSTRAINT payments_status_check CHECK (status IN ('PENDING', 'SUCCEEDED', 'DECLINED', 'CANCELLED'));

-- Для карты нужны последние цифры, для PayPal — идентификатор заказа в PayPal.
ALTER TABLE payments.payments
    ADD CONSTRAINT payments_method_details_check CHECK (
        (method = 'CARD' AND card_last4 IS NOT NULL) OR
        (method = 'PAYPAL' AND provider_reference IS NOT NULL)
    );

CREATE INDEX IF NOT EXISTS payments_order_idx ON payments.payments (order_id, created_at);
