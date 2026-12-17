-- 008: частичные возвраты по позициям заказа.
-- Заказ хранит уже возвращённые количества позиций и суммарно возвращённую сумму;
-- платёж хранит уже возвращённую часть суммы (возможен частичный возврат платежа).

ALTER TABLE orders ADD COLUMN IF NOT EXISTS refunded_items JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE orders ADD COLUMN IF NOT EXISTS refunded_kopecks BIGINT NOT NULL DEFAULT 0
    CHECK (refunded_kopecks >= 0);

ALTER TABLE payments ADD COLUMN IF NOT EXISTS refunded_kopecks BIGINT NOT NULL DEFAULT 0
    CHECK (refunded_kopecks >= 0);

COMMENT ON COLUMN orders.refunded_items IS 'productId -> уже возвращённое количество';
COMMENT ON COLUMN orders.refunded_kopecks IS 'Суммарно возвращённые деньги по заказу';
COMMENT ON COLUMN payments.refunded_kopecks IS 'Уже возвращённая часть суммы платежа';
