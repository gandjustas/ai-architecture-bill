-- 006: скидки при оформлении заказа.
-- Сумма заказа = subtotal - discount; промокод сохраняется для аудита.

ALTER TABLE orders ADD COLUMN IF NOT EXISTS subtotal_kopecks BIGINT NOT NULL DEFAULT 0
    CHECK (subtotal_kopecks >= 0);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_kopecks BIGINT NOT NULL DEFAULT 0
    CHECK (discount_kopecks >= 0);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS promo_code TEXT;

-- Для уже существующих заказов: считаем, что скидки не было,
-- поэтому subtotal = total, discount = 0.
UPDATE orders SET subtotal_kopecks = total_kopecks, discount_kopecks = 0 WHERE subtotal_kopecks = 0;

COMMENT ON COLUMN orders.subtotal_kopecks IS 'Сумма до скидки';
COMMENT ON COLUMN orders.discount_kopecks IS 'Скидка (не более 50% от subtotal)';
COMMENT ON COLUMN orders.promo_code IS 'Применённый промокод (если был)';
