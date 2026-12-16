BEGIN;
-- Исторические записи не содержат сведений о регионе.
ALTER TABLE users ADD COLUMN region text CHECK (btrim(region) <> '');
ALTER TABLE orders ADD COLUMN delivery_address jsonb,
  ADD COLUMN delivery_region text GENERATED ALWAYS AS (delivery_address->>'region') STORED,
  ADD CHECK (delivery_address IS NULL OR (delivery_region IS NOT NULL AND btrim(delivery_region) <> ''));
CREATE INDEX orders_delivery_region_idx ON orders(delivery_region,id);
COMMIT;
