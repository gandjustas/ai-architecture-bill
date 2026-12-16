-- Частичная оплата: несколько платежей на заказ, в том числе разными способами.

-- Успешных платежей на заказ теперь может быть несколько.
DROP INDEX IF EXISTS payments_one_success_per_order;

-- cancelling: отмена начата, часть платежей уже возвращена, но возврат по какому-то
-- платежу не удался. Из этого статуса возможна только повторная отмена.
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
ALTER TABLE orders ADD CONSTRAINT orders_status_check
    CHECK (status IN ('pending_payment', 'paid', 'delivered', 'cancelling', 'cancelled'));

-- Переплата запрещена: сумма успешных и ожидающих (зарезервированных) платежей
-- не может превышать сумму заказа (после скидки). Приложение проверяет это под
-- блокировкой заказа; триггер — страховка на уровне БД.
CREATE OR REPLACE FUNCTION check_payments_not_exceed_order_total() RETURNS trigger AS $$
DECLARE
    committed BIGINT;
    order_total BIGINT;
BEGIN
    SELECT total_kopecks INTO order_total FROM orders WHERE id = NEW.order_id;
    SELECT COALESCE(SUM(amount_kopecks), 0) INTO committed
        FROM payments WHERE order_id = NEW.order_id AND status IN ('pending', 'succeeded');
    IF committed > order_total THEN
        RAISE EXCEPTION 'Payments for order % (%) exceed order total (%)', NEW.order_id, committed, order_total
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER payments_not_exceed_order_total
    AFTER INSERT OR UPDATE OF status, amount_kopecks ON payments
    FOR EACH ROW EXECUTE FUNCTION check_payments_not_exceed_order_total();

ALTER TABLE payments ADD CONSTRAINT payments_amount_positive CHECK (amount_kopecks > 0) NOT VALID;
