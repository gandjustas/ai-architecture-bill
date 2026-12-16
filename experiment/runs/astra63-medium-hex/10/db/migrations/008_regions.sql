BEGIN;
-- No trustworthy region or address exists for legacy records.
ALTER TABLE users ADD COLUMN region text CHECK (length(trim(region)) BETWEEN 1 AND 100);
ALTER TABLE orders ADD COLUMN delivery_address jsonb;
ALTER TABLE orders ADD COLUMN delivery_region text
  GENERATED ALWAYS AS (delivery_address ->> 'region') STORED;
ALTER TABLE orders ADD CHECK (delivery_address IS NULL OR
  (delivery_region IS NOT NULL AND length(trim(delivery_region)) BETWEEN 1 AND 100
   AND COALESCE(length(trim(delivery_address ->> 'address')), 0) BETWEEN 1 AND 500));
CREATE INDEX orders_by_region ON orders(delivery_region, created_at DESC);
CREATE VIEW order_payment_regions AS
  SELECT id AS order_id, delivery_region FROM orders WHERE delivery_region IS NOT NULL;
COMMIT;
