-- Этап сборки заказа и причина отмены.
--
-- Сборка — признак (assembly_started_at), а не отдельный статус: её можно начать
-- и для неоплаченного, и для оплаченного заказа. После начала сборки заказ отменить нельзя,
-- доставить — только оплаченный заказ с начатой сборкой.
-- Причину отмены передаёт тот, кто отменяет; она хранится в заказе и в возвращённом платеже.

-- orders ---------------------------------------------------------------------

ALTER TABLE orders.orders
    ADD COLUMN assembly_started_at timestamptz,
    ADD COLUMN cancellation_reason text;

-- Заказы, доставленные до появления этапа сборки, считаем собранными в момент оплаты.
UPDATE orders.orders
   SET assembly_started_at = paid_at
 WHERE status = 'delivered' AND assembly_started_at IS NULL;

-- Заказы, отменённые до появления причины.
UPDATE orders.orders
   SET cancellation_reason = 'Причина не указана'
 WHERE status = 'cancelled' AND cancellation_reason IS NULL;

ALTER TABLE orders.orders
    -- Сборка начинается до доставки и исключает отмену.
    ADD CONSTRAINT orders_assembly_started_at_check
        CHECK (CASE status
                   WHEN 'delivered' THEN assembly_started_at IS NOT NULL
                   WHEN 'cancelled' THEN assembly_started_at IS NULL
                   ELSE TRUE
               END),
    ADD CONSTRAINT orders_cancellation_reason_check
        CHECK ((status = 'cancelled') = (cancellation_reason IS NOT NULL)),
    ADD CONSTRAINT orders_cancellation_reason_length_check
        CHECK (cancellation_reason IS NULL OR char_length(cancellation_reason) BETWEEN 1 AND 500);

-- payments -------------------------------------------------------------------

ALTER TABLE payments.payments ADD COLUMN refund_reason text;

UPDATE payments.payments
   SET refund_reason = 'Причина не указана'
 WHERE status = 'refunded' AND refund_reason IS NULL;

ALTER TABLE payments.payments
    ADD CONSTRAINT payments_refund_reason_check
        CHECK ((status = 'refunded') = (refund_reason IS NOT NULL)),
    ADD CONSTRAINT payments_refund_reason_length_check
        CHECK (refund_reason IS NULL OR char_length(refund_reason) BETWEEN 1 AND 500);
