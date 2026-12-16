BEGIN;

ALTER TABLE products RENAME COLUMN price_kopecks TO price_minor;
ALTER TABLE orders RENAME COLUMN total_kopecks TO total_minor;
ALTER TABLE order_items RENAME COLUMN unit_price_kopecks TO unit_price_minor;

ALTER TABLE products ADD COLUMN currency text NOT NULL DEFAULT 'RUB'
    CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE orders ADD COLUMN currency text NOT NULL DEFAULT 'RUB'
    CHECK (currency IN ('RUB', 'USD', 'EUR'));

ALTER TABLE products ALTER COLUMN currency DROP DEFAULT;
ALTER TABLE orders ALTER COLUMN currency DROP DEFAULT;

COMMIT;
