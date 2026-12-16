BEGIN;
ALTER TABLE users ADD COLUMN region text CHECK (length(btrim(region)) BETWEEN 1 AND 128);
ALTER TABLE orders
  ADD COLUMN delivery_address jsonb,
  ADD COLUMN delivery_region text GENERATED ALWAYS AS (delivery_address->>'region') STORED,
  ADD CHECK (delivery_address IS NULL OR (
    jsonb_typeof(delivery_address) = 'object'
    AND delivery_address ?& ARRAY['region','line']
    AND jsonb_typeof(delivery_address->'region') = 'string'
    AND jsonb_typeof(delivery_address->'line') = 'string'
    AND length(btrim(delivery_address->>'line')) > 0
    AND length(btrim(delivery_region)) BETWEEN 1 AND 128
  ));
CREATE INDEX orders_region_date ON orders(delivery_region, created_at DESC);
-- Read contract for the payments register.
CREATE VIEW order_delivery_regions AS SELECT id AS order_id, delivery_region FROM orders;
COMMIT;
