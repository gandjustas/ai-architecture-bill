BEGIN;

ALTER TABLE orders
  ADD COLUMN promo_code text,
  ADD COLUMN subtotal_kopecks numeric(38,0) CHECK (subtotal_kopecks >= 0),
  ADD COLUMN discount_kopecks numeric(38,0) NOT NULL DEFAULT 0
    CHECK (discount_kopecks >= 0 AND discount_kopecks * 2 <= subtotal_kopecks);

UPDATE orders o SET subtotal_kopecks = (
  SELECT coalesce(sum(i.price_kopecks::bigint * i.quantity), 0)
  FROM order_items i WHERE i.order_id = o.id
);

ALTER TABLE orders
  ALTER COLUMN subtotal_kopecks SET NOT NULL,
  ALTER COLUMN discount_kopecks DROP DEFAULT,
  ADD COLUMN total_kopecks numeric(38,0) GENERATED ALWAYS AS (subtotal_kopecks - discount_kopecks) STORED;

COMMIT;
