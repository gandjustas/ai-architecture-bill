BEGIN;

ALTER TABLE users ADD COLUMN region text CHECK (btrim(region) <> '');

ALTER TABLE orders
    ADD COLUMN delivery_region text CHECK (btrim(delivery_region) <> ''),
    ADD COLUMN delivery_address text CHECK (btrim(delivery_address) <> ''),
    ADD CONSTRAINT orders_delivery_address_check CHECK ((delivery_region IS NULL) = (delivery_address IS NULL));

COMMIT;
