-- 004: мультитвалютность. Валюта появляется у товара, заказа и платежа.
-- Все суммы по-прежнему хранятся целыми числами (копейки/центы) в своей валюте.

ALTER TABLE products ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB'
    CHECK (currency IN ('RUB', 'USD', 'EUR'));

ALTER TABLE orders ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB'
    CHECK (currency IN ('RUB', 'USD', 'EUR'));

ALTER TABLE payments ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB'
    CHECK (currency IN ('RUB', 'USD', 'EUR'));

COMMENT ON COLUMN products.currency IS 'Валюта цены товара';
COMMENT ON COLUMN orders.currency IS 'Валюта заказа (все позиции в одной валюте)';
COMMENT ON COLUMN payments.currency IS 'Валюта платежа (совпадает с валютой заказа)';
