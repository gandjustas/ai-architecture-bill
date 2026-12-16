-- Скидки. total_kopecks по-прежнему сумма К ОПЛАТЕ (после скидки): по ней идут оплата, возврат
-- и проверка минимальной суммы. Новые поля хранят, как она получена.

ALTER TABLE orders ADD COLUMN subtotal_kopecks BIGINT;
UPDATE orders SET subtotal_kopecks = total_kopecks;   -- у существующих заказов скидки не было
ALTER TABLE orders ALTER COLUMN subtotal_kopecks SET NOT NULL;

ALTER TABLE orders ADD COLUMN discount_kopecks BIGINT  NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN discount_percent INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN discount_type    TEXT;
ALTER TABLE orders ADD COLUMN promo_code       TEXT;

ALTER TABLE orders ADD CONSTRAINT orders_discount_type_check CHECK (discount_type IN ('volume', 'promo'));
-- Инварианты расчёта: итог = сумма − скидка, скидка не больше 50% суммы.
ALTER TABLE orders ADD CONSTRAINT orders_discount_consistent_check CHECK (
    discount_kopecks >= 0
    AND discount_kopecks * 2 <= subtotal_kopecks
    AND total_kopecks = subtotal_kopecks - discount_kopecks
    AND (discount_kopecks = 0) = (discount_type IS NULL)
);
