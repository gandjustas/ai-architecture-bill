-- Регионы и региональный доступ.
--
-- users: у пользователя появляется регион (код ISO 3166-2, например RU-MOW). Менеджер и администратор
-- видят и отменяют только заказы своего региона, поддержка видит платежи только по заказам своего региона.
-- Регион назначает администратор; у существующих пользователей его нет (сотрудник без региона
-- чужих заказов и платежей не видит, пока регион не назначен).
--
-- orders: адрес доставки, который покупатель указывает при оформлении; регион доставки берётся из него.
-- Адрес хранится целиком или отсутствует: у заказов, оформленных до этой миграции, адреса нет —
-- их видит только покупатель.
--
-- payments: регион доставки заказа копируется в платёж при его создании (регион заказа не меняется),
-- чтобы контекст payments фильтровал платежи без обращения к чужой схеме.

-- users ----------------------------------------------------------------------

ALTER TABLE users.users
    ADD COLUMN region text NULL
        CONSTRAINT users_region_format CHECK (region ~ '^[A-Z]{2}(-[A-Z0-9]{1,10})?$');

CREATE INDEX users_region_idx ON users.users (region) WHERE region IS NOT NULL;

-- orders ---------------------------------------------------------------------

ALTER TABLE orders.orders
    ADD COLUMN delivery_region      text NULL
        CONSTRAINT orders_delivery_region_format CHECK (delivery_region ~ '^[A-Z]{2}(-[A-Z0-9]{1,10})?$'),
    ADD COLUMN delivery_city        text NULL CHECK (char_length(delivery_city) BETWEEN 1 AND 100),
    ADD COLUMN delivery_line        text NULL CHECK (char_length(delivery_line) BETWEEN 1 AND 300),
    ADD COLUMN delivery_postal_code text NULL CHECK (char_length(delivery_postal_code) BETWEEN 2 AND 15),
    ADD CONSTRAINT orders_delivery_address_complete CHECK (
        (delivery_region IS NULL AND delivery_city IS NULL AND delivery_line IS NULL AND delivery_postal_code IS NULL)
        OR (delivery_region IS NOT NULL AND delivery_city IS NOT NULL AND delivery_line IS NOT NULL)
    );

-- Список заказов сотрудника: заказы его региона, новые сначала.
CREATE INDEX orders_delivery_region_created_idx
    ON orders.orders (delivery_region, created_at DESC, id DESC)
    WHERE delivery_region IS NOT NULL;

-- payments -------------------------------------------------------------------

ALTER TABLE payments.payments
    ADD COLUMN order_region text NULL
        CONSTRAINT payments_order_region_format CHECK (order_region ~ '^[A-Z]{2}(-[A-Z0-9]{1,10})?$');

-- У существующих заказов адреса нет, поэтому переносить нечего; заполнение оставлено на случай,
-- если адреса старых заказов будут загружены до применения миграции. Однократное чтение соседней
-- схемы допустимо только здесь, в миграции.
UPDATE payments.payments p
   SET order_region = o.delivery_region
  FROM orders.orders o
 WHERE o.id = p.order_id
   AND o.delivery_region IS NOT NULL;

CREATE INDEX payments_order_region_created_idx
    ON payments.payments (order_region, created_at DESC, id DESC)
    WHERE order_region IS NOT NULL;
