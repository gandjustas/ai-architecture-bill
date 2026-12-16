BEGIN;

-- Исторические регионы неизвестны. NULL не совпадает ни с одним регионом сотрудника.
ALTER TABLE users ADD COLUMN region text CHECK (length(trim(region)) > 0);
ALTER TABLE orders ADD COLUMN delivery_address jsonb;
ALTER TABLE orders ADD COLUMN delivery_region text
  GENERATED ALWAYS AS (delivery_address->>'region') STORED;
ALTER TABLE orders ADD CHECK (delivery_address IS NULL OR
  (delivery_region IS NOT NULL AND length(trim(delivery_region)) > 0));
CREATE INDEX orders_region ON orders (delivery_region, created_at DESC, id DESC);

COMMIT;
