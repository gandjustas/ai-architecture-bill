-- Многовалютность: суммы хранятся в минимальных единицах валюты (*_minor) + код валюты.
-- Существующие данные были в рублях — им проставляется RUB.

-- catalog: у цены товара есть валюта -----------------------------------
ALTER TABLE catalog.products RENAME COLUMN price_kopecks TO price_minor;
ALTER TABLE catalog.products ADD COLUMN currency TEXT NOT NULL DEFAULT 'RUB';
ALTER TABLE catalog.products ALTER COLUMN currency DROP DEFAULT;
ALTER TABLE catalog.products
    ADD CONSTRAINT products_currency_check CHECK (currency IN ('RUB', 'USD', 'EUR'));

-- orders: валюта заказа одна на весь заказ -------------------------------
ALTER TABLE orders.orders RENAME COLUMN total_kopecks TO total_minor;
ALTER TABLE orders.orders ADD COLUMN currency TEXT NOT NULL DEFAULT 'RUB';
ALTER TABLE orders.orders ALTER COLUMN currency DROP DEFAULT;
ALTER TABLE orders.orders
    ADD CONSTRAINT orders_currency_check CHECK (currency IN ('RUB', 'USD', 'EUR'));

-- Цена позиции — в валюте заказа (отдельной колонки валюты у позиции нет намеренно).
ALTER TABLE orders.order_lines RENAME COLUMN unit_price_kopecks TO unit_price_minor;

-- payments: платёж и возврат — в валюте заказа ---------------------------
ALTER TABLE payments.payments RENAME COLUMN amount_kopecks TO amount_minor;
ALTER TABLE payments.payments ADD COLUMN currency TEXT NOT NULL DEFAULT 'RUB';
ALTER TABLE payments.payments ALTER COLUMN currency DROP DEFAULT;
ALTER TABLE payments.payments
    ADD CONSTRAINT payments_currency_check CHECK (currency IN ('RUB', 'USD', 'EUR'));

ALTER TABLE payments.refunds RENAME COLUMN amount_kopecks TO amount_minor;
ALTER TABLE payments.refunds ADD COLUMN currency TEXT NOT NULL DEFAULT 'RUB';
ALTER TABLE payments.refunds ALTER COLUMN currency DROP DEFAULT;
ALTER TABLE payments.refunds
    ADD CONSTRAINT refunds_currency_check CHECK (currency IN ('RUB', 'USD', 'EUR'));
