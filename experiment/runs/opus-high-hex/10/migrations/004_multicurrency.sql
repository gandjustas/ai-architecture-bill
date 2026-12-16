-- Многовалютность: у цены товара, заказа и платежа появляется валюта (RUB, USD, EUR).
--
-- Суммы по-прежнему целые числа минимальных единиц валюты (копейки, центы),
-- поэтому столбцы *_kopecks переименованы в *_minor. Все существующие данные были
-- в рублях: новые столбцы валюты заполняются значением 'RUB', после чего
-- значение по умолчанию убирается — дальше валюту всегда задаёт приложение.
--
-- Валюта позиций заказа хранится только в orders.orders: в одном заказе все позиции
-- в одной валюте (инвариант домена), отдельная колонка у order_items дала бы
-- возможность противоречия.
--
-- Безымянные CHECK-ограничения на суммы из 001 названы PostgreSQL детерминированно
-- (<таблица>_<столбец>_check); они удаляются и создаются заново с явными именами.

-- catalog --------------------------------------------------------------------

ALTER TABLE catalog.products RENAME COLUMN price_kopecks TO price_minor;
ALTER TABLE catalog.products DROP CONSTRAINT IF EXISTS products_price_kopecks_check;
ALTER TABLE catalog.products
    ADD COLUMN currency char(3) NOT NULL DEFAULT 'RUB',
    ADD CONSTRAINT products_price_minor_check CHECK (price_minor > 0),
    ADD CONSTRAINT products_currency_check CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE catalog.products ALTER COLUMN currency DROP DEFAULT;

-- orders ---------------------------------------------------------------------

ALTER TABLE orders.orders RENAME COLUMN total_kopecks TO total_minor;
ALTER TABLE orders.orders DROP CONSTRAINT IF EXISTS orders_total_kopecks_check;
ALTER TABLE orders.orders
    ADD COLUMN currency char(3) NOT NULL DEFAULT 'RUB',
    ADD CONSTRAINT orders_total_minor_check CHECK (total_minor >= 0),
    ADD CONSTRAINT orders_currency_check CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE orders.orders ALTER COLUMN currency DROP DEFAULT;

ALTER TABLE orders.order_items RENAME COLUMN unit_price_kopecks TO unit_price_minor;
ALTER TABLE orders.order_items DROP CONSTRAINT IF EXISTS order_items_unit_price_kopecks_check;
ALTER TABLE orders.order_items
    ADD CONSTRAINT order_items_unit_price_minor_check CHECK (unit_price_minor >= 0);

-- payments -------------------------------------------------------------------

ALTER TABLE payments.payments RENAME COLUMN amount_kopecks TO amount_minor;
ALTER TABLE payments.payments DROP CONSTRAINT IF EXISTS payments_amount_kopecks_check;
ALTER TABLE payments.payments
    ADD COLUMN currency char(3) NOT NULL DEFAULT 'RUB',
    ADD CONSTRAINT payments_amount_minor_check CHECK (amount_minor > 0),
    ADD CONSTRAINT payments_currency_check CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE payments.payments ALTER COLUMN currency DROP DEFAULT;
