-- Скидки на заказ.
--
-- subtotal_minor — сумма «цена × количество» по позициям, до скидки;
-- total_minor   — сумма после скидки: её оплачивают, возвращают и сравнивают с минимальной суммой.
-- Скидка фиксируется при оформлении: 10% за заказ больше 5000 ₽ (100 $ / 100 €)
-- или 20% по промокоду SALE20; применяется большая, но не больше 50% суммы.

ALTER TABLE orders.orders
    ADD COLUMN subtotal_minor   bigint,
    ADD COLUMN discount_minor   bigint NOT NULL DEFAULT 0,
    ADD COLUMN discount_percent integer,
    ADD COLUMN discount_kind    text,
    ADD COLUMN promo_code       text;

-- Заказы, оформленные до появления скидок, были без скидки.
UPDATE orders.orders SET subtotal_minor = total_minor WHERE subtotal_minor IS NULL;

ALTER TABLE orders.orders
    ALTER COLUMN subtotal_minor SET NOT NULL,
    ALTER COLUMN discount_minor DROP DEFAULT;

ALTER TABLE orders.orders
    ADD CONSTRAINT orders_subtotal_minor_check CHECK (subtotal_minor >= 0),
    ADD CONSTRAINT orders_discount_minor_check
        CHECK (discount_minor >= 0 AND discount_minor * 2 <= subtotal_minor),
    ADD CONSTRAINT orders_total_after_discount_check
        CHECK (total_minor = subtotal_minor - discount_minor),
    ADD CONSTRAINT orders_discount_kind_check
        CHECK (discount_kind IS NULL OR discount_kind IN ('large_order', 'promo_code')),
    -- Скидка либо есть целиком (вид и процент), либо её нет вовсе.
    ADD CONSTRAINT orders_discount_presence_check
        CHECK (CASE
                   WHEN discount_kind IS NULL THEN discount_percent IS NULL AND discount_minor = 0
                   ELSE discount_percent BETWEEN 1 AND 50
               END),
    ADD CONSTRAINT orders_promo_discount_check
        CHECK (discount_kind IS DISTINCT FROM 'promo_code' OR promo_code IS NOT NULL),
    ADD CONSTRAINT orders_promo_code_check
        CHECK (promo_code IS NULL OR (promo_code = upper(promo_code) AND char_length(promo_code) BETWEEN 1 AND 50));
