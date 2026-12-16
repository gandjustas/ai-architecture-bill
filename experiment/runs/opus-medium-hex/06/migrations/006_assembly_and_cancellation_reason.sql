-- Этап сборки заказа и причина отмены.
-- assembly_started_at: признак «сборка начата» (NULL — не начата). После начала сборки заказ не отменяется.
-- cancellation_reason: причина отмены, которую указал отменивший.
ALTER TABLE orders.orders ADD COLUMN IF NOT EXISTS assembly_started_at TIMESTAMPTZ;
ALTER TABLE orders.orders ADD COLUMN IF NOT EXISTS cancellation_reason TEXT;

-- Уже отменённые заказы получили отмену до появления правила — причина неизвестна.
UPDATE orders.orders SET cancellation_reason = 'Причина не указана'
 WHERE status = 'CANCELLED' AND cancellation_reason IS NULL;

ALTER TABLE orders.orders DROP CONSTRAINT IF EXISTS orders_cancellation_reason_check;
ALTER TABLE orders.orders
    ADD CONSTRAINT orders_cancellation_reason_check
    CHECK ((status = 'CANCELLED') = (cancellation_reason IS NOT NULL));

-- Доставленный заказ уже был собран: проставляем начало сборки задним числом.
UPDATE orders.orders SET assembly_started_at = delivered_at
 WHERE status = 'DELIVERED' AND assembly_started_at IS NULL;
