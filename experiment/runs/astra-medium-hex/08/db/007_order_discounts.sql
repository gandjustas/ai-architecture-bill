BEGIN;
ALTER TABLE orders
  ADD COLUMN promo_code text,
  ADD COLUMN discount_percent smallint NOT NULL DEFAULT 0 CHECK (discount_percent BETWEEN 0 AND 50);
COMMIT;
