-- Регионы. Сотрудники (менеджер, поддержка, администратор) работают только с заказами своего региона.
-- Справочник расширяется обычным INSERT.

CREATE TABLE IF NOT EXISTS regions (
    code TEXT PRIMARY KEY CHECK (code ~ '^[A-Z0-9-]{2,16}$'),
    name TEXT NOT NULL
);

INSERT INTO regions (code, name) VALUES
    ('MOW', 'Москва'),
    ('MOS', 'Московская область'),
    ('SPE', 'Санкт-Петербург'),
    ('LEN', 'Ленинградская область'),
    ('NVS', 'Новосибирская область'),
    ('SVE', 'Свердловская область'),
    ('TA',  'Республика Татарстан')
ON CONFLICT (code) DO NOTHING;

-- Регион пользователя. Для покупателя не используется; сотрудник без региона не видит ни одного заказа.
ALTER TABLE users ADD COLUMN region TEXT REFERENCES regions(code);

-- Адрес и регион доставки заказа. Регион берётся из адреса при оформлении.
-- Заказы, оформленные до этой миграции, остаются без региона и видны только владельцу.
ALTER TABLE orders
    ADD COLUMN delivery_address JSONB,
    ADD COLUMN delivery_region TEXT REFERENCES regions(code);
ALTER TABLE orders ADD CONSTRAINT orders_delivery_region_matches_address
    CHECK (delivery_address IS NULL OR delivery_region = delivery_address->>'region');

CREATE INDEX IF NOT EXISTS orders_delivery_region_idx ON orders(delivery_region, created_at DESC);
