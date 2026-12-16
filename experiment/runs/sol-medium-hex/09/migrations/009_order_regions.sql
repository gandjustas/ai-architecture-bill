BEGIN;

ALTER TABLE users ADD COLUMN region text
    CHECK (region IS NULL OR char_length(btrim(region)) BETWEEN 1 AND 120);

ALTER TABLE orders
    ADD COLUMN shipping_region text
        CHECK (shipping_region IS NULL OR char_length(btrim(shipping_region)) BETWEEN 1 AND 120),
    ADD COLUMN shipping_address_line text
        CHECK (shipping_address_line IS NULL OR btrim(shipping_address_line) <> ''),
    ADD CONSTRAINT orders_shipping_address_check CHECK (
        (shipping_region IS NULL) = (shipping_address_line IS NULL)
    );

CREATE INDEX orders_shipping_region_created_idx
    ON orders (shipping_region, created_at DESC, id DESC)
    WHERE shipping_region IS NOT NULL;

COMMIT;
