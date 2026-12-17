-- 003: статус «доставлен» для заказов и поддержка возвратов в платежах.

-- Заказы: добавляем статус 'delivered'.
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
ALTER TABLE orders ADD CONSTRAINT orders_status_check
    CHECK (status IN ('pending_payment', 'paid', 'delivered', 'cancelled'));

-- Платежи: статус 'refunded' и идентификатор операции у провайдера.
ALTER TABLE payments ADD COLUMN IF NOT EXISTS external_id TEXT;

ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_status_check;
ALTER TABLE payments ADD CONSTRAINT payments_status_check
    CHECK (status IN ('pending', 'succeeded', 'failed', 'refunded'));

COMMENT ON COLUMN payments.external_id IS 'Идентификатор операции во внешней системе провайдера';
