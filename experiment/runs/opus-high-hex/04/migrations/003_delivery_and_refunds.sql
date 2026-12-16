-- Статус «доставлен», отмена оплаченного заказа, возвраты денег.
--
-- Безымянные CHECK-ограничения из 001 PostgreSQL назвал детерминированно
-- (<таблица>_<столбец>_check для ограничения столбца, <таблица>_check, <таблица>_check1 — для табличных),
-- поэтому они удаляются по этим именам. Новые ограничения названы явно.

-- orders ---------------------------------------------------------------------

ALTER TABLE orders.orders ADD COLUMN delivered_at timestamptz;

ALTER TABLE orders.orders DROP CONSTRAINT IF EXISTS orders_status_check;
ALTER TABLE orders.orders DROP CONSTRAINT IF EXISTS orders_check;   -- (status = 'paid') = (paid_at IS NOT NULL)
ALTER TABLE orders.orders DROP CONSTRAINT IF EXISTS orders_check1;  -- (status = 'cancelled') = (cancelled_at IS NOT NULL)

ALTER TABLE orders.orders
    ADD CONSTRAINT orders_status_check
        CHECK (status IN ('pending_payment', 'paid', 'delivered', 'cancelled')),
    -- Оплаченный и доставленный заказы имеют время оплаты; ожидающий оплаты — нет.
    -- Отменённый может иметь paid_at: значит, деньги были возвращены.
    ADD CONSTRAINT orders_paid_at_check
        CHECK (CASE status
                   WHEN 'pending_payment' THEN paid_at IS NULL
                   WHEN 'paid'            THEN paid_at IS NOT NULL
                   WHEN 'delivered'       THEN paid_at IS NOT NULL
                   ELSE TRUE
               END),
    ADD CONSTRAINT orders_delivered_at_check
        CHECK ((status = 'delivered') = (delivered_at IS NOT NULL)),
    ADD CONSTRAINT orders_cancelled_at_check
        CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL));

-- payments -------------------------------------------------------------------

ALTER TABLE payments.payments
    ADD COLUMN refund_id   text,
    ADD COLUMN refunded_at timestamptz;

ALTER TABLE payments.payments DROP CONSTRAINT IF EXISTS payments_status_check;
ALTER TABLE payments.payments DROP CONSTRAINT IF EXISTS payments_check;  -- (status = 'succeeded') = (provider_transaction_id IS NOT NULL)

ALTER TABLE payments.payments
    ADD CONSTRAINT payments_status_check
        CHECK (status IN ('pending', 'succeeded', 'declined', 'refunded')),
    ADD CONSTRAINT payments_transaction_check
        CHECK ((provider_transaction_id IS NOT NULL) = (status IN ('succeeded', 'refunded'))),
    ADD CONSTRAINT payments_refund_check
        CHECK ((status = 'refunded') = (refund_id IS NOT NULL AND refunded_at IS NOT NULL));

-- Возвращённый платёж по-прежнему считается «тем самым» платежом заказа.
DROP INDEX payments.payments_one_success_per_order;
CREATE UNIQUE INDEX payments_one_success_per_order
    ON payments.payments (order_id) WHERE status IN ('succeeded', 'refunded');
