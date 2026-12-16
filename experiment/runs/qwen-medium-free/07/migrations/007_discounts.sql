ALTER TABLE orders ADD COLUMN IF NOT EXISTS subtotal_kopecks BIGINT;
UPDATE orders SET subtotal_kopecks = total_kopecks WHERE subtotal_kopecks IS NULL;
ALTER TABLE orders ALTER COLUMN subtotal_kopecks SET NOT NULL;

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS discount_kopecks BIGINT NOT NULL DEFAULT 0
    CHECK (discount_kopecks >= 0);

ALTER TABLE orders ADD COLUMN IF NOT EXISTS promo_code TEXT;
