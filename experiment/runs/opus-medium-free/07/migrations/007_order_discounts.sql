-- Скидки. total_kopecks теперь — сумма к оплате после скидки (с ней работают оплата,
-- возврат и правило минимальной суммы); subtotal_kopecks — сумма «цена × количество».

ALTER TABLE orders
    ADD COLUMN subtotal_kopecks BIGINT,
    ADD COLUMN discount_kopecks BIGINT NOT NULL DEFAULT 0,
    ADD COLUMN discount_type TEXT CHECK (discount_type IN ('volume', 'promo')),
    ADD COLUMN discount_percent INTEGER CHECK (discount_percent BETWEEN 1 AND 50),
    ADD COLUMN promo_code TEXT;

UPDATE orders SET subtotal_kopecks = total_kopecks WHERE subtotal_kopecks IS NULL;
ALTER TABLE orders ALTER COLUMN subtotal_kopecks SET NOT NULL;

ALTER TABLE orders ADD CONSTRAINT orders_discount_consistent CHECK (
    discount_kopecks >= 0
    AND total_kopecks = subtotal_kopecks - discount_kopecks
    -- Скидка не больше 50% суммы позиций.
    AND discount_kopecks * 2 <= subtotal_kopecks
    AND ((discount_kopecks = 0 AND discount_type IS NULL) OR discount_type IS NOT NULL)
);
