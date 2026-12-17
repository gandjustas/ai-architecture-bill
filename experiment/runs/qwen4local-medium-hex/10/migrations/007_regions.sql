-- 007: регионы пользователей, заказов и платежей.
-- Регион заказа берётся из адреса доставки при оформлении;
-- платёж наследует регион заказа (для фильтрации видимости поддержки).

ALTER TABLE users ADD COLUMN IF NOT EXISTS region TEXT NOT NULL DEFAULT 'unknown';

ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_region TEXT NOT NULL DEFAULT 'unknown';

ALTER TABLE payments ADD COLUMN IF NOT EXISTS region TEXT NOT NULL DEFAULT 'unknown';

COMMENT ON COLUMN users.region IS 'Регион пользователя (для сотрудников — регион видимости)';
COMMENT ON COLUMN orders.delivery_region IS 'Регион доставки (из адреса покупателя при оформлении)';
COMMENT ON COLUMN payments.region IS 'Регион, унаследованный от заказа';
