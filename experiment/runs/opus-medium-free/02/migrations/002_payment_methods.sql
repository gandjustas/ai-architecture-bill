-- Второй способ оплаты: PayPal (двухшаговый: создание заказа в PayPal -> подтверждение покупателем -> capture).

ALTER TABLE payments
    ADD COLUMN method TEXT NOT NULL DEFAULT 'card' CHECK (method IN ('card', 'paypal')),
    ADD COLUMN provider_order_id TEXT,
    ADD COLUMN approval_url TEXT,
    ADD COLUMN payer_email TEXT,
    ADD COLUMN updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    ALTER COLUMN card_last4 DROP NOT NULL;

ALTER TABLE payments ALTER COLUMN method DROP DEFAULT;

-- pending: ожидает подтверждения покупателем в PayPal; voided: аннулирован (заказ отменён).
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_status_check;
ALTER TABLE payments ADD CONSTRAINT payments_status_check
    CHECK (status IN ('pending', 'succeeded', 'declined', 'voided'));

ALTER TABLE payments ADD CONSTRAINT payments_method_fields_check CHECK (
    (method = 'card' AND card_last4 IS NOT NULL)
    OR (method = 'paypal' AND provider_order_id IS NOT NULL)
);

CREATE UNIQUE INDEX IF NOT EXISTS payments_provider_order_uidx
    ON payments(method, provider_order_id) WHERE provider_order_id IS NOT NULL;
