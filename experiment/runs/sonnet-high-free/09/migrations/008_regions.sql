-- Регионы. У пользователя есть регион (для менеджера, поддержки и администратора он определяет, какие
-- заказы и платежи им доступны). У заказа — адрес доставки и регион доставки, взятый из этого адреса при
-- оформлении. Регион хранится в нормализованном виде (без лишних пробелов, в нижнем регистре),
-- чтобы «Москва» и « москва » считались одним регионом.

ALTER TABLE users ADD COLUMN region TEXT;
ALTER TABLE users ADD CONSTRAINT users_region_check CHECK (region IS NULL OR btrim(region) <> '');

-- У заказов, оформленных до появления адресов, адреса нет: их видит только владелец
-- (по региону они не совпадают ни с чьим регионом).
ALTER TABLE orders ADD COLUMN delivery_address JSONB;
ALTER TABLE orders ADD COLUMN delivery_region  TEXT;
ALTER TABLE orders ADD CONSTRAINT orders_delivery_region_check CHECK (
    (delivery_address IS NULL) = (delivery_region IS NULL)
    AND (delivery_region IS NULL OR btrim(delivery_region) <> '')
);

CREATE INDEX orders_delivery_region_idx ON orders (delivery_region, id DESC);
