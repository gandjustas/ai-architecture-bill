BEGIN;

ALTER TABLE users ADD COLUMN region text COLLATE "C"
    CHECK (char_length(btrim(region)) BETWEEN 1 AND 100);

ALTER TABLE orders
    ADD COLUMN shipping_region text COLLATE "C" CHECK (char_length(btrim(shipping_region)) BETWEEN 1 AND 100),
    ADD COLUMN shipping_address text,
    ADD CONSTRAINT order_shipping_address_check CHECK (
        (shipping_region IS NULL) = (shipping_address IS NULL)
        AND (shipping_address IS NULL OR char_length(btrim(shipping_address)) > 0)
    );

CREATE INDEX orders_shipping_region_created_idx ON orders (shipping_region, created_at DESC, id DESC);

COMMIT;
