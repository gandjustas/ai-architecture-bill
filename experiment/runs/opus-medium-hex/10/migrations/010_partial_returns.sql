-- Частичные возвраты: менеджер или администратор возвращает деньги за часть позиций
-- заказа, не отменяя его. По одному платежу теперь может быть несколько возвратов.

-- payments: сколько по платежу уже возвращено ----------------------------------
ALTER TABLE payments.payments ADD COLUMN IF NOT EXISTS refunded_minor BIGINT NOT NULL DEFAULT 0;
UPDATE payments.payments SET refunded_minor = amount_minor WHERE status = 'REFUNDED' AND refunded_minor = 0;
ALTER TABLE payments.payments DROP CONSTRAINT IF EXISTS payments_refunded_check;
ALTER TABLE payments.payments
    ADD CONSTRAINT payments_refunded_check CHECK (refunded_minor >= 0 AND refunded_minor <= amount_minor);

-- payments: снимаем «один возврат на платёж», идемпотентность — по ключу запроса ----
DROP INDEX IF EXISTS payments.refunds_one_per_payment;
ALTER TABLE payments.refunds ADD COLUMN IF NOT EXISTS request_key TEXT;
-- Прежде возврат был только при отмене и один на платёж — ключ однозначен.
UPDATE payments.refunds SET request_key = 'cancel:' || order_id || ':' || payment_id WHERE request_key IS NULL;
ALTER TABLE payments.refunds ALTER COLUMN request_key SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS refunds_request_key_uidx ON payments.refunds (request_key);
CREATE INDEX IF NOT EXISTS refunds_payment_idx ON payments.refunds (payment_id);

-- orders: возвраты позиций ------------------------------------------------------
CREATE TABLE IF NOT EXISTS orders.order_returns (
    id           TEXT        PRIMARY KEY,
    order_id     TEXT        NOT NULL REFERENCES orders.orders (id) ON DELETE CASCADE,
    amount_minor BIGINT      NOT NULL CHECK (amount_minor >= 0),
    reason       TEXT        NOT NULL,
    initiated_by TEXT        NOT NULL,
    created_at   TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS order_returns_order_idx ON orders.order_returns (order_id, created_at);

CREATE TABLE IF NOT EXISTS orders.order_return_items (
    return_id  TEXT    NOT NULL REFERENCES orders.order_returns (id) ON DELETE CASCADE,
    product_id TEXT    NOT NULL,
    quantity   INTEGER NOT NULL CHECK (quantity > 0),
    PRIMARY KEY (return_id, product_id)
);

-- Как сумма возврата распределена по платежам заказа (в порядке их поступления).
CREATE TABLE IF NOT EXISTS orders.order_return_refunds (
    return_id    TEXT    NOT NULL REFERENCES orders.order_returns (id) ON DELETE CASCADE,
    position     INTEGER NOT NULL,
    payment_id   TEXT    NOT NULL,
    amount_minor BIGINT  NOT NULL CHECK (amount_minor > 0),
    PRIMARY KEY (return_id, position),
    UNIQUE (return_id, payment_id)
);
