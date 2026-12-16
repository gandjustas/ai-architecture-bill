-- Скидки на заказ. total_minor теперь хранит сумму к оплате (после скидки),
-- subtotal_minor — «цена × количество» до скидки. Скидка фиксируется при оформлении.
ALTER TABLE orders.orders ADD COLUMN IF NOT EXISTS subtotal_minor   BIGINT;
ALTER TABLE orders.orders ADD COLUMN IF NOT EXISTS discount_kind    TEXT;
ALTER TABLE orders.orders ADD COLUMN IF NOT EXISTS discount_percent INTEGER;
ALTER TABLE orders.orders ADD COLUMN IF NOT EXISTS discount_minor   BIGINT;
ALTER TABLE orders.orders ADD COLUMN IF NOT EXISTS promo_code       TEXT;

-- Старые заказы оформлены без скидки.
UPDATE orders.orders SET subtotal_minor = total_minor WHERE subtotal_minor IS NULL;
ALTER TABLE orders.orders ALTER COLUMN subtotal_minor SET NOT NULL;

ALTER TABLE orders.orders DROP CONSTRAINT IF EXISTS orders_discount_check;
ALTER TABLE orders.orders
    ADD CONSTRAINT orders_discount_check CHECK (
        (discount_kind IS NULL AND discount_percent IS NULL AND discount_minor IS NULL AND promo_code IS NULL
            AND total_minor = subtotal_minor)
        OR (discount_kind IN ('VOLUME', 'PROMO_CODE')
            AND discount_percent BETWEEN 1 AND 50
            AND discount_minor > 0
            AND discount_minor * 2 <= subtotal_minor            -- не больше 50% суммы
            AND total_minor = subtotal_minor - discount_minor
            AND (discount_kind = 'PROMO_CODE') = (promo_code IS NOT NULL))
    );
