-- Статус "доставлен", возвраты денег при отмене оплаченного заказа, уведомления покупателю.

ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
ALTER TABLE orders ADD CONSTRAINT orders_status_check
    CHECK (status IN ('pending_payment', 'paid', 'delivered', 'cancelled'));
ALTER TABLE orders ADD COLUMN delivered_at TIMESTAMPTZ;

-- Возвраты. Делаются через того же провайдера, которым был оплачен заказ.
CREATE TABLE IF NOT EXISTS refunds (
    id                 BIGSERIAL PRIMARY KEY,
    order_id           BIGINT NOT NULL REFERENCES orders(id),
    payment_id         BIGINT NOT NULL REFERENCES payments(id),
    method             TEXT NOT NULL CHECK (method IN ('card', 'paypal')),
    amount_kopecks     BIGINT NOT NULL CHECK (amount_kopecks > 0),
    status             TEXT NOT NULL CHECK (status IN ('succeeded', 'failed')),
    provider_refund_id TEXT,
    failure_reason     TEXT,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS refunds_order_id_idx ON refunds(order_id);
-- Не более одного успешного (полного) возврата на платёж.
CREATE UNIQUE INDEX IF NOT EXISTS refunds_one_success_per_payment
    ON refunds(payment_id) WHERE status = 'succeeded';

-- Outbox уведомлений: запись создаётся в той же транзакции, что и бизнес-изменение,
-- отправка происходит после коммита; неотправленные дошлёт фоновый цикл.
CREATE TABLE IF NOT EXISTS notifications (
    id         BIGSERIAL PRIMARY KEY,
    user_id    BIGINT NOT NULL REFERENCES users(id),
    channel    TEXT NOT NULL DEFAULT 'email' CHECK (channel IN ('email')),
    recipient  TEXT NOT NULL,
    subject    TEXT NOT NULL,
    body       TEXT NOT NULL,
    status     TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
    attempts   INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    sent_at    TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS notifications_pending_idx ON notifications(id) WHERE status = 'pending';
