-- Схема БД сервиса заказов интернет-магазина.
-- Идемпотентна: безопасно запускать повторно (автоматически при старте, если INIT_DB=true).
-- Все денежные значения хранятся целыми числами в минорных единицах валюты
-- (копейки для RUB, центы для USD/EUR — у всех поддерживаемых валют 2 знака).
-- Валюта обозначается кодом ISO 4217: RUB, USD, EUR.

CREATE TABLE IF NOT EXISTS users (
    id            BIGSERIAL PRIMARY KEY,
    email         TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    name          TEXT NOT NULL,
    role          TEXT NOT NULL CHECK (role IN ('customer', 'manager', 'support', 'admin')),
    region        TEXT NOT NULL CHECK (region IN ('moscow', 'spb', 'regions')),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS products (
    id           BIGSERIAL PRIMARY KEY,
    name         TEXT NOT NULL,
    description  TEXT,
    currency     TEXT   NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR')),
    price_minor  BIGINT NOT NULL CHECK (price_minor >= 0),
    stock        INTEGER NOT NULL CHECK (stock >= 0),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cart_items (
    user_id    BIGINT  NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    product_id BIGINT  NOT NULL REFERENCES products (id) ON DELETE CASCADE,
    quantity   INTEGER NOT NULL CHECK (quantity > 0),
    PRIMARY KEY (user_id, product_id)
);

-- Заказ целиком живёт в одной валюте (валюта товаров корзины).
-- total_minor — сумма К ОПЛАТЕ: сумма позиций минус скидка.
CREATE TABLE IF NOT EXISTS orders (
    id            BIGSERIAL PRIMARY KEY,
    user_id       BIGINT NOT NULL REFERENCES users (id),
    status        TEXT   NOT NULL CHECK (status IN ('pending_payment', 'paid', 'delivered', 'cancelled')),
    currency      TEXT   NOT NULL CHECK (currency IN ('RUB', 'USD', 'EUR')),
    total_minor   BIGINT NOT NULL CHECK (total_minor >= 0),
    discount_minor   BIGINT  NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
    discount_percent INTEGER NOT NULL DEFAULT 0 CHECK (discount_percent BETWEEN 0 AND 50),
    promo_code       TEXT,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    paid_at           TIMESTAMPTZ,
    packing_started_at TIMESTAMPTZ,     -- этап сборки: после него отмена запрещена
    delivered_at      TIMESTAMPTZ,
    cancelled_at      TIMESTAMPTZ,
    cancel_reason     TEXT,             -- причина отмены (передаёт тот, кто отменяет)
    delivery_region   TEXT   NOT NULL CHECK (delivery_region IN ('moscow', 'spb', 'regions')),
    delivery_address  JSONB  NOT NULL    -- адрес доставки покупателя (см. DeliveryAddress)
);

CREATE TABLE IF NOT EXISTS order_items (
    id               BIGSERIAL PRIMARY KEY,
    order_id         BIGINT NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
    product_id       BIGINT NOT NULL REFERENCES products (id),
    product_name     TEXT   NOT NULL,           -- снимок названия на момент заказа
    unit_price_minor BIGINT NOT NULL CHECK (unit_price_minor >= 0), -- снимок цены в валюте заказа
    quantity         INTEGER NOT NULL CHECK (quantity > 0),
    refunded_quantity INTEGER NOT NULL DEFAULT 0 CHECK (refunded_quantity >= 0) -- сколько уже возвращено
);

-- Состав позиций частичного возврата (привязан к первому платёжному
-- возврату операции; распределение по платежам видно в строках refunds).
CREATE TABLE IF NOT EXISTS refund_items (
    id            BIGSERIAL PRIMARY KEY,
    refund_id     BIGINT NOT NULL REFERENCES refunds (id) ON DELETE CASCADE,
    order_item_id BIGINT NOT NULL REFERENCES order_items (id),
    quantity      INTEGER NOT NULL CHECK (quantity > 0)
);

-- Попытки оплаты: картой (method = 'card', одношаговый шлюз) и через PayPal
-- (method = 'paypal', многошаговый: pending -> approved -> succeeded/cancelled).
-- Суммы — в валюте заказа. Данные карт не храним: только последние 4 цифры.
CREATE TABLE IF NOT EXISTS payments (
    id             BIGSERIAL PRIMARY KEY,
    order_id       BIGINT NOT NULL REFERENCES orders (id),
    method         TEXT   NOT NULL DEFAULT 'card' CHECK (method IN ('card', 'paypal')),
    currency       TEXT   NOT NULL CHECK (currency IN ('RUB', 'USD', 'EUR')),
    amount_minor   BIGINT NOT NULL CHECK (amount_minor >= 0),
    status         TEXT   NOT NULL CHECK (status IN ('pending', 'approved', 'succeeded', 'failed', 'cancelled')),
    card_last4     TEXT,              -- только для card
    transaction_id TEXT,              -- id транзакции шлюза / id платежа PayPal
    payer_email    TEXT,              -- только для paypal
    approval_token TEXT UNIQUE,       -- только для paypal: токен страницы подтверждения
    message        TEXT   NOT NULL,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Возвраты средств: оформляются через того же провайдера, которым был
-- оплачен заказ (method повторяет method исходного платежа), в валюте заказа.
-- Причина возврата — причина отмены заказа.
CREATE TABLE IF NOT EXISTS refunds (
    id             BIGSERIAL PRIMARY KEY,
    order_id       BIGINT NOT NULL REFERENCES orders (id),
    payment_id     BIGINT NOT NULL REFERENCES payments (id),
    method         TEXT   NOT NULL CHECK (method IN ('card', 'paypal')),
    currency       TEXT   NOT NULL CHECK (currency IN ('RUB', 'USD', 'EUR')),
    amount_minor   BIGINT NOT NULL CHECK (amount_minor >= 0),
    status         TEXT   NOT NULL CHECK (status IN ('succeeded', 'failed')),
    transaction_id TEXT   NOT NULL,
    message        TEXT   NOT NULL,
    reason         TEXT   NOT NULL,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- История уведомлений покупателям (отправка — заглушка: запись в БД + консоль).
CREATE TABLE IF NOT EXISTS notifications (
    id         BIGSERIAL PRIMARY KEY,
    user_id    BIGINT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    type       TEXT   NOT NULL,
    message    TEXT   NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_orders_user_id     ON orders (user_id);
CREATE INDEX IF NOT EXISTS idx_orders_status      ON orders (status);
CREATE INDEX IF NOT EXISTS idx_order_items_order  ON order_items (order_id);
CREATE INDEX IF NOT EXISTS idx_payments_order     ON payments (order_id);
CREATE INDEX IF NOT EXISTS idx_products_name      ON products (name);
CREATE INDEX IF NOT EXISTS idx_products_currency  ON products (currency);
CREATE INDEX IF NOT EXISTS idx_refunds_order      ON refunds (order_id);
CREATE INDEX IF NOT EXISTS idx_refund_items_refund ON refund_items (refund_id);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications (user_id, created_at);
