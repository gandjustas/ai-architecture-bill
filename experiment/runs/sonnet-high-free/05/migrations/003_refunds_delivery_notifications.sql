-- Доставка, возвраты и уведомления.

-- Статус «доставлен» (выставляет администратор). После него отмена невозможна.
ALTER TABLE orders DROP CONSTRAINT orders_status_check;
ALTER TABLE orders ADD CONSTRAINT orders_status_check
    CHECK (status IN ('pending', 'paid', 'delivered', 'cancelled'));
ALTER TABLE orders ADD COLUMN delivered_at TIMESTAMPTZ;

-- Возврат денег по успешной оплате. Один возврат на платёж (UNIQUE), повторная попытка
-- после отказа провайдера переиспользует ту же строку. id возврата служит ключом идемпотентности
-- запроса к провайдеру: повтор не приведёт к двойному возврату.
--   pending   — возврат начат (запрос к провайдеру выполняется или будет повторён);
--   succeeded — провайдер вернул деньги;
--   failed    — провайдер отказал, заказ остаётся оплаченным.
CREATE TABLE refunds (
    id                SERIAL PRIMARY KEY,
    payment_id        INTEGER     NOT NULL UNIQUE REFERENCES payments (id),
    order_id          INTEGER     NOT NULL REFERENCES orders (id),
    method            TEXT        NOT NULL CHECK (method IN ('card', 'paypal')),
    amount_kopecks    BIGINT      NOT NULL CHECK (amount_kopecks >= 0),
    status            TEXT        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'succeeded', 'failed')),
    gateway_reference TEXT,
    failure_reason    TEXT,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    completed_at      TIMESTAMPTZ
);

CREATE INDEX refunds_order_idx ON refunds (order_id);

-- Уведомления покупателям. Строка создаётся в той же транзакции, что и событие,
-- а отправка выполняется после коммита; неудачные отправки остаются со статусом failed.
CREATE TABLE notifications (
    id         SERIAL PRIMARY KEY,
    user_id    INTEGER     NOT NULL REFERENCES users (id),
    order_id   INTEGER     REFERENCES orders (id),
    type       TEXT        NOT NULL,
    subject    TEXT        NOT NULL,
    body       TEXT        NOT NULL,
    status     TEXT        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
    attempts   INTEGER     NOT NULL DEFAULT 0,
    last_error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    sent_at    TIMESTAMPTZ
);

CREATE INDEX notifications_user_idx ON notifications (user_id, id DESC);
