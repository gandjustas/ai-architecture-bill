-- Оплата частями: у заказа может быть несколько успешных платежей (в том числе разными способами).

-- payments: снимаем ограничение «один успешный платёж на заказ».
DROP INDEX IF EXISTS payments.payments_one_success_per_order;
CREATE INDEX IF NOT EXISTS payments_order_idx ON payments.payments (order_id, created_at);

-- orders: засчитанные платежи хранит сам заказ (orders решает, когда заказ оплачен).
CREATE TABLE IF NOT EXISTS orders.order_payments (
    order_id     TEXT        NOT NULL REFERENCES orders.orders (id) ON DELETE CASCADE,
    payment_id   TEXT        NOT NULL,
    amount_minor BIGINT      NOT NULL CHECK (amount_minor > 0),
    received_at  TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (order_id, payment_id)
);
-- Один платёж засчитывается только в один заказ.
CREATE UNIQUE INDEX IF NOT EXISTS order_payments_payment_uidx ON orders.order_payments (payment_id);

-- Перенос: прежде заказ оплачивался одним платежом на полную сумму.
INSERT INTO orders.order_payments (order_id, payment_id, amount_minor, received_at)
SELECT id, payment_id, total_minor, COALESCE(paid_at, created_at)
  FROM orders.orders
 WHERE payment_id IS NOT NULL
ON CONFLICT DO NOTHING;

ALTER TABLE orders.orders DROP COLUMN IF EXISTS payment_id;
