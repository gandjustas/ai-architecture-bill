-- Возврат денег за часть позиций без отмены заказа.

-- Сколько единиц позиции уже возвращено (на склад и деньгами).
ALTER TABLE order_items ADD COLUMN returned_quantity INTEGER NOT NULL DEFAULT 0;
ALTER TABLE order_items ADD CONSTRAINT order_items_returned_le_quantity
    CHECK (returned_quantity >= 0 AND returned_quantity <= quantity);

-- Возврат позиций. amount_kopecks — сумма к возврату с учётом скидки заказа;
-- refunded_kopecks — сколько из неё уже вернули провайдеры. Если часть возврата
-- провайдер отклонил, статус refund_incomplete и возврат можно повторить.
CREATE TABLE IF NOT EXISTS order_returns (
    id               BIGSERIAL PRIMARY KEY,
    order_id         BIGINT NOT NULL REFERENCES orders(id),
    reason           TEXT NOT NULL,
    -- 0 возможно, если возвращаются позиции с нулевой ценой (только склад).
    amount_kopecks   BIGINT NOT NULL CHECK (amount_kopecks >= 0),
    refunded_kopecks BIGINT NOT NULL DEFAULT 0 CHECK (refunded_kopecks >= 0),
    currency         TEXT NOT NULL CHECK (currency IN ('RUB', 'USD', 'EUR')),
    status           TEXT NOT NULL CHECK (status IN ('completed', 'refund_incomplete')),
    created_by       BIGINT NOT NULL REFERENCES users(id),
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (refunded_kopecks <= amount_kopecks),
    CHECK ((status = 'completed') = (refunded_kopecks = amount_kopecks))
);
CREATE INDEX IF NOT EXISTS order_returns_order_id_idx ON order_returns(order_id);

CREATE TABLE IF NOT EXISTS order_return_items (
    return_id       BIGINT NOT NULL REFERENCES order_returns(id) ON DELETE CASCADE,
    product_id      BIGINT NOT NULL,
    quantity        INTEGER NOT NULL CHECK (quantity > 0),
    -- Доля суммы возврата, приходящаяся на позицию (с учётом скидки), для отображения.
    amount_kopecks  BIGINT NOT NULL CHECK (amount_kopecks >= 0),
    PRIMARY KEY (return_id, product_id)
);

-- Возвраты денег теперь могут быть частичными и многократными по одному платежу.
DROP INDEX IF EXISTS refunds_one_success_per_payment;
ALTER TABLE refunds ADD COLUMN return_id BIGINT REFERENCES order_returns(id);

-- Сумма успешных возвратов по платежу не может превышать сумму платежа.
CREATE OR REPLACE FUNCTION check_refunds_not_exceed_payment() RETURNS trigger AS $$
DECLARE
    refunded BIGINT;
    paid BIGINT;
BEGIN
    IF NEW.status <> 'succeeded' THEN
        RETURN NULL;
    END IF;
    SELECT amount_kopecks INTO paid FROM payments WHERE id = NEW.payment_id;
    SELECT COALESCE(SUM(amount_kopecks), 0) INTO refunded
        FROM refunds WHERE payment_id = NEW.payment_id AND status = 'succeeded';
    IF refunded > paid THEN
        RAISE EXCEPTION 'Refunds for payment % (%) exceed payment amount (%)', NEW.payment_id, refunded, paid
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER refunds_not_exceed_payment
    AFTER INSERT OR UPDATE OF status, amount_kopecks ON refunds
    FOR EACH ROW EXECUTE FUNCTION check_refunds_not_exceed_payment();
