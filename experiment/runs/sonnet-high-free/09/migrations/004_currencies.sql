-- Многовалютность: RUB, USD, EUR. Суммы по-прежнему в минорных единицах (копейки/центы).

-- Валюта цены товара. Существующие товары считаются рублёвыми.
ALTER TABLE products ADD COLUMN currency TEXT NOT NULL DEFAULT 'RUB'
    CHECK (currency IN ('RUB', 'USD', 'EUR'));

-- Валюта заказа = валюта всех его товаров. Платёж, возврат и PayPal-заказ проходят в ней же.
-- Для уже существующих строк подставляется RUB, затем DEFAULT снимается: новый код
-- обязан задавать валюту явно.
ALTER TABLE orders ADD COLUMN currency TEXT NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE orders ALTER COLUMN currency DROP DEFAULT;

ALTER TABLE payments ADD COLUMN currency TEXT NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE payments ALTER COLUMN currency DROP DEFAULT;

ALTER TABLE refunds ADD COLUMN currency TEXT NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE refunds ALTER COLUMN currency DROP DEFAULT;

ALTER TABLE paypal_checkouts ADD COLUMN currency TEXT NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE paypal_checkouts ALTER COLUMN currency DROP DEFAULT;
