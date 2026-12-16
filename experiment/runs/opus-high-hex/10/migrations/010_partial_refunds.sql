-- Возврат части позиций заказа с возвратом денег, без отмены заказа.
--
-- orders: возвраты позиций (несколько на заказ). Сумма возврата посчитана по позициям с учётом скидки
-- заказа; сумма всех возвратов не больше оплаченного (проверяет агрегат Order под блокировкой заказа).
--
-- payments: возврат по платежу теперь может быть частичным и многократным, поэтому вместо полей
-- refund_id / refunded_at / refund_reason в строке платежа — таблица payment_refunds. Платёж остаётся
-- succeeded, пока возвращено не всё, и становится refunded, когда возвращена вся сумма.

-- orders ---------------------------------------------------------------------

CREATE TABLE orders.order_returns (
    id           uuid        PRIMARY KEY,
    order_id     uuid        NOT NULL REFERENCES orders.orders (id),
    amount_minor bigint      NOT NULL CHECK (amount_minor >= 0),
    reason       text        NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 500),
    returned_at  timestamptz NOT NULL
);

CREATE INDEX order_returns_order_idx ON orders.order_returns (order_id, returned_at);

CREATE TABLE orders.order_return_items (
    return_id  uuid    NOT NULL REFERENCES orders.order_returns (id),
    product_id uuid    NOT NULL,
    quantity   integer NOT NULL CHECK (quantity > 0),
    PRIMARY KEY (return_id, product_id)
);

-- payments -------------------------------------------------------------------

CREATE TABLE payments.payment_refunds (
    payment_id         uuid        NOT NULL REFERENCES payments.payments (id),
    -- returnId возврата позиций или cancel:<orderId> при отмене; ключ идемпотентности возврата.
    operation_id       text        NOT NULL CHECK (char_length(operation_id) BETWEEN 1 AND 100),
    provider_refund_id text        NOT NULL,
    amount_minor       bigint      NOT NULL CHECK (amount_minor > 0),
    reason             text        NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 500),
    refunded_at        timestamptz NOT NULL,
    PRIMARY KEY (payment_id, operation_id)
);

-- До этой миграции платёж возвращался только целиком и только при отмене заказа.
INSERT INTO payments.payment_refunds (payment_id, operation_id, provider_refund_id, amount_minor, reason, refunded_at)
SELECT id, 'cancel:' || order_id::text, refund_id, amount_minor, refund_reason, refunded_at
  FROM payments.payments
 WHERE status = 'refunded';

ALTER TABLE payments.payments DROP CONSTRAINT IF EXISTS payments_refund_check;
ALTER TABLE payments.payments DROP CONSTRAINT IF EXISTS payments_refund_reason_check;
ALTER TABLE payments.payments DROP CONSTRAINT IF EXISTS payments_refund_reason_length_check;

ALTER TABLE payments.payments
    DROP COLUMN refund_id,
    DROP COLUMN refunded_at,
    DROP COLUMN refund_reason;
