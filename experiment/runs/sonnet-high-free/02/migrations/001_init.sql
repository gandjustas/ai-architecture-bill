-- Все денежные суммы хранятся в копейках (целые числа).

CREATE TABLE users (
    id            SERIAL PRIMARY KEY,
    email         TEXT        NOT NULL UNIQUE,
    password_hash TEXT        NOT NULL,
    role          TEXT        NOT NULL DEFAULT 'customer' CHECK (role IN ('customer', 'admin')),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE products (
    id           SERIAL PRIMARY KEY,
    name         TEXT        NOT NULL CHECK (length(name) > 0),
    description  TEXT        NOT NULL DEFAULT '',
    price_kopecks INTEGER    NOT NULL CHECK (price_kopecks >= 0),
    stock        INTEGER     NOT NULL CHECK (stock >= 0),
    is_active    BOOLEAN     NOT NULL DEFAULT TRUE,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX products_active_idx ON products (is_active, id);

CREATE TABLE cart_items (
    user_id    INTEGER     NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    product_id INTEGER     NOT NULL REFERENCES products (id) ON DELETE CASCADE,
    quantity   INTEGER     NOT NULL CHECK (quantity > 0),
    added_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, product_id)
);

CREATE TABLE orders (
    id            SERIAL PRIMARY KEY,
    user_id       INTEGER     NOT NULL REFERENCES users (id),
    status        TEXT        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'cancelled')),
    total_kopecks BIGINT      NOT NULL CHECK (total_kopecks >= 0),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    paid_at       TIMESTAMPTZ,
    cancelled_at  TIMESTAMPTZ
);

CREATE INDEX orders_user_idx ON orders (user_id, id DESC);
CREATE INDEX orders_status_idx ON orders (status, id DESC);

-- Позиции заказа хранят снимок названия и цены на момент оформления.
CREATE TABLE order_items (
    id            SERIAL PRIMARY KEY,
    order_id      INTEGER NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
    product_id    INTEGER NOT NULL REFERENCES products (id),
    product_name  TEXT    NOT NULL,
    price_kopecks INTEGER NOT NULL CHECK (price_kopecks >= 0),
    quantity      INTEGER NOT NULL CHECK (quantity > 0)
);

CREATE INDEX order_items_order_idx ON order_items (order_id);

-- Попытки оплаты. Номер карты не хранится, только последние 4 цифры.
CREATE TABLE payments (
    id               SERIAL PRIMARY KEY,
    order_id         INTEGER     NOT NULL REFERENCES orders (id),
    amount_kopecks   BIGINT      NOT NULL CHECK (amount_kopecks >= 0),
    status           TEXT        NOT NULL CHECK (status IN ('succeeded', 'failed')),
    card_last4       TEXT        NOT NULL,
    gateway_reference TEXT,
    failure_reason   TEXT,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX payments_order_idx ON payments (order_id);
