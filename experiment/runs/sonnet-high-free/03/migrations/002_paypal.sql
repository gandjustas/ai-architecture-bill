-- Второй способ оплаты: PayPal.

ALTER TABLE payments ADD COLUMN method TEXT NOT NULL DEFAULT 'card' CHECK (method IN ('card', 'paypal'));
ALTER TABLE payments ALTER COLUMN card_last4 DROP NOT NULL;
ALTER TABLE payments ADD CONSTRAINT payments_card_last4_check CHECK (method <> 'card' OR card_last4 IS NOT NULL);

-- Оплата через PayPal двухшаговая: сначала создаётся PayPal-заказ (покупатель идёт на approve-ссылку),
-- затем сервис делает capture. Эта таблица связывает PayPal-заказ с нашим заказом и суммой.
CREATE TABLE paypal_checkouts (
    paypal_order_id TEXT        PRIMARY KEY,
    order_id        INTEGER     NOT NULL REFERENCES orders (id),
    amount_kopecks  BIGINT      NOT NULL CHECK (amount_kopecks >= 0),
    status          TEXT        NOT NULL DEFAULT 'created' CHECK (status IN ('created', 'completed', 'failed', 'voided')),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX paypal_checkouts_order_idx ON paypal_checkouts (order_id);
