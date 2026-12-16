-- Каждый ограниченный контекст владеет своей схемой.
-- Внешних ключей между схемами нет: контексты связаны только идентификаторами.

CREATE SCHEMA IF NOT EXISTS users;
CREATE SCHEMA IF NOT EXISTS catalog;
CREATE SCHEMA IF NOT EXISTS orders;
CREATE SCHEMA IF NOT EXISTS payments;

-- users ---------------------------------------------------------------------

CREATE TABLE users.users (
    id            uuid        PRIMARY KEY,
    email         text        NOT NULL,
    password_hash text        NOT NULL,
    role          text        NOT NULL CHECK (role IN ('customer', 'admin')),
    created_at    timestamptz NOT NULL,
    CONSTRAINT users_email_key UNIQUE (email),
    CONSTRAINT users_email_lowercase CHECK (email = lower(email))
);

-- catalog -------------------------------------------------------------------

CREATE TABLE catalog.products (
    id            uuid        PRIMARY KEY,
    name          text        NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
    description   text        NOT NULL DEFAULT '',
    price_kopecks bigint      NOT NULL CHECK (price_kopecks > 0),
    stock         integer     NOT NULL CHECK (stock >= 0),
    created_at    timestamptz NOT NULL,
    updated_at    timestamptz NOT NULL
);

CREATE INDEX products_created_at_idx ON catalog.products (created_at DESC, id DESC);

-- orders --------------------------------------------------------------------

CREATE TABLE orders.cart_items (
    customer_id uuid    NOT NULL,
    product_id  uuid    NOT NULL,
    quantity    integer NOT NULL CHECK (quantity BETWEEN 1 AND 1000),
    position    integer NOT NULL,
    PRIMARY KEY (customer_id, product_id)
);

CREATE TABLE orders.orders (
    id            uuid        PRIMARY KEY,
    customer_id   uuid        NOT NULL,
    status        text        NOT NULL CHECK (status IN ('pending_payment', 'paid', 'cancelled')),
    total_kopecks bigint      NOT NULL CHECK (total_kopecks >= 0),
    created_at    timestamptz NOT NULL,
    updated_at    timestamptz NOT NULL,
    paid_at       timestamptz,
    cancelled_at  timestamptz,
    CHECK ((status = 'paid') = (paid_at IS NOT NULL)),
    CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL))
);

CREATE INDEX orders_customer_created_idx ON orders.orders (customer_id, created_at DESC, id DESC);
CREATE INDEX orders_created_idx ON orders.orders (created_at DESC, id DESC);

CREATE TABLE orders.order_items (
    order_id           uuid    NOT NULL REFERENCES orders.orders (id) ON DELETE CASCADE,
    product_id         uuid    NOT NULL,
    product_name       text    NOT NULL,
    unit_price_kopecks bigint  NOT NULL CHECK (unit_price_kopecks >= 0),
    quantity           integer NOT NULL CHECK (quantity > 0),
    PRIMARY KEY (order_id, product_id)
);

-- payments ------------------------------------------------------------------

CREATE TABLE payments.payments (
    id                      uuid        PRIMARY KEY,
    order_id                uuid        NOT NULL,
    amount_kopecks          bigint      NOT NULL CHECK (amount_kopecks > 0),
    status                  text        NOT NULL CHECK (status IN ('succeeded', 'declined')),
    card_brand              text        NOT NULL,
    card_last4              char(4)     NOT NULL,
    provider_transaction_id text,
    decline_reason          text,
    created_at              timestamptz NOT NULL,
    CHECK ((status = 'succeeded') = (provider_transaction_id IS NOT NULL)),
    CHECK ((status = 'declined') = (decline_reason IS NOT NULL))
);

CREATE INDEX payments_order_idx ON payments.payments (order_id, created_at);

-- Не более одного успешного платежа на заказ (защита от двойного списания).
CREATE UNIQUE INDEX payments_one_success_per_order ON payments.payments (order_id) WHERE status = 'succeeded';
