-- Регионы: у пользователя — регион, у заказа — адрес и регион доставки.
-- Менеджер и администратор видят/отменяют только заказы своего региона доставки,
-- поддержка видит платежи только по заказам своего региона.

-- users ----------------------------------------------------------------------
ALTER TABLE users.users ADD COLUMN IF NOT EXISTS region TEXT;
-- Сотрудники, заведённые до появления регионов, получают служебный регион UNASSIGNED:
-- пока администратор не назначит им реальный регион, они не видят чужих заказов.
UPDATE users.users SET region = 'UNASSIGNED' WHERE role <> 'customer' AND region IS NULL;
ALTER TABLE users.users DROP CONSTRAINT IF EXISTS users_staff_region_check;
ALTER TABLE users.users
    ADD CONSTRAINT users_staff_region_check CHECK (role = 'customer' OR region IS NOT NULL);

-- orders ---------------------------------------------------------------------
ALTER TABLE orders.orders ADD COLUMN IF NOT EXISTS delivery_region      TEXT;
ALTER TABLE orders.orders ADD COLUMN IF NOT EXISTS delivery_city        TEXT;
ALTER TABLE orders.orders ADD COLUMN IF NOT EXISTS delivery_street      TEXT;
ALTER TABLE orders.orders ADD COLUMN IF NOT EXISTS delivery_postal_code TEXT;

-- Старые заказы оформлены без адреса: берём регион покупателя, иначе UNASSIGNED.
UPDATE orders.orders o
   SET delivery_region = COALESCE(u.region, 'UNASSIGNED'),
       delivery_city   = 'не указан',
       delivery_street = 'не указан'
  FROM users.users u
 WHERE u.id = o.customer_id AND o.delivery_region IS NULL;
UPDATE orders.orders
   SET delivery_region = 'UNASSIGNED', delivery_city = 'не указан', delivery_street = 'не указан'
 WHERE delivery_region IS NULL;

ALTER TABLE orders.orders ALTER COLUMN delivery_region SET NOT NULL;
ALTER TABLE orders.orders ALTER COLUMN delivery_city   SET NOT NULL;
ALTER TABLE orders.orders ALTER COLUMN delivery_street SET NOT NULL;

CREATE INDEX IF NOT EXISTS orders_delivery_region_idx ON orders.orders (delivery_region, created_at DESC);
