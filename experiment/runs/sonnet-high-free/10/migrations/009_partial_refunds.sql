-- Возврат денег за часть позиций заказа (без отмены заказа).
--
-- order_returns — одна операция «вернуть позиции»: какие позиции, на какую сумму, кто и почему.
-- Сумма считается по возвращаемым позициям с учётом скидки заказа (см. src/pricing.ts, netOfSubtotal).
--   pending   — возврат начат: запросы к провайдерам выполняются или были неполными и будут повторены;
--   succeeded — все платёжные возвраты выполнены, позиции возвращены на склад.
-- Не больше одной незавершённой (pending) операции на заказ.
CREATE TABLE order_returns (
    id             SERIAL PRIMARY KEY,
    order_id       INTEGER     NOT NULL REFERENCES orders (id),
    amount_kopecks BIGINT      NOT NULL CHECK (amount_kopecks >= 0),
    currency       TEXT        NOT NULL CHECK (currency IN ('RUB', 'USD', 'EUR')),
    reason         TEXT        NOT NULL,
    created_by     INTEGER     NOT NULL REFERENCES users (id),
    status         TEXT        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'succeeded')),
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    completed_at   TIMESTAMPTZ
);

CREATE INDEX order_returns_order_idx ON order_returns (order_id);
CREATE UNIQUE INDEX order_returns_one_open_idx ON order_returns (order_id) WHERE status = 'pending';

CREATE TABLE order_return_items (
    id            SERIAL PRIMARY KEY,
    return_id     INTEGER NOT NULL REFERENCES order_returns (id) ON DELETE CASCADE,
    order_item_id INTEGER NOT NULL REFERENCES order_items (id),
    quantity      INTEGER NOT NULL CHECK (quantity > 0),
    UNIQUE (return_id, order_item_id)
);

CREATE INDEX order_return_items_item_idx ON order_return_items (order_item_id);

-- refunds теперь — платёжный возврат по КОНКРЕТНОМУ платежу и может быть частичным: по одному платежу
-- бывает несколько возвратов (по позициям и при отмене заказа). Если заказ оплачен несколькими платежами,
-- возврат распределяется по ним — по одной строке refunds на каждый затронутый платёж.
--   return_id IS NULL     — возврат при отмене заказа (не больше одного на платёж);
--   return_id IS NOT NULL — часть возврата по позициям order_returns (не больше одного на платёж).
DO $$
DECLARE
    c TEXT;
BEGIN
    SELECT conname INTO c
    FROM pg_constraint
    WHERE conrelid = 'refunds'::regclass
      AND contype = 'u'
      AND conkey = ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid = 'refunds'::regclass AND attname = 'payment_id')];
    IF c IS NOT NULL THEN
        EXECUTE format('ALTER TABLE refunds DROP CONSTRAINT %I', c);
    END IF;
END $$;

ALTER TABLE refunds ADD COLUMN return_id INTEGER REFERENCES order_returns (id);

CREATE UNIQUE INDEX refunds_cancellation_payment_uidx ON refunds (payment_id) WHERE return_id IS NULL;
CREATE UNIQUE INDEX refunds_return_payment_uidx ON refunds (return_id, payment_id) WHERE return_id IS NOT NULL;
CREATE INDEX refunds_payment_idx ON refunds (payment_id);
