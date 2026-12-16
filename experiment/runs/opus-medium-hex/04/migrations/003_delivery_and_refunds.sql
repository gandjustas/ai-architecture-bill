-- Статус «доставлен», отмена оплаченных заказов с возвратом денег.

-- orders ----------------------------------------------------------------
ALTER TABLE orders.orders ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ;

ALTER TABLE orders.orders DROP CONSTRAINT IF EXISTS orders_status_check;
ALTER TABLE orders.orders
    ADD CONSTRAINT orders_status_check CHECK (status IN ('PENDING_PAYMENT', 'PAID', 'DELIVERED', 'CANCELLED'));

-- payments --------------------------------------------------------------
ALTER TABLE payments.payments DROP CONSTRAINT IF EXISTS payments_status_check;
ALTER TABLE payments.payments
    ADD CONSTRAINT payments_status_check
    CHECK (status IN ('PENDING', 'SUCCEEDED', 'DECLINED', 'CANCELLED', 'REFUNDED'));

CREATE TABLE IF NOT EXISTS payments.refunds (
    id                 TEXT PRIMARY KEY,
    payment_id         TEXT        NOT NULL REFERENCES payments.payments (id),
    order_id           TEXT        NOT NULL,
    customer_id        TEXT        NOT NULL,
    amount_kopecks     BIGINT      NOT NULL CHECK (amount_kopecks > 0),
    method             TEXT        NOT NULL CHECK (method IN ('CARD', 'PAYPAL')),
    provider_refund_id TEXT        NOT NULL,
    reason             TEXT        NOT NULL,
    created_at         TIMESTAMPTZ NOT NULL
);
-- Возврат полной суммы: не больше одного на платёж.
CREATE UNIQUE INDEX IF NOT EXISTS refunds_one_per_payment ON payments.refunds (payment_id);
CREATE INDEX IF NOT EXISTS refunds_order_idx ON payments.refunds (order_id, created_at);
