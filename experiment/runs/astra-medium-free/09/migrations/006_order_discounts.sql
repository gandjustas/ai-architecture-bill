BEGIN;
ALTER TABLE orders
  ADD COLUMN promo_code text,
  ADD COLUMN subtotal_kopecks numeric CHECK (subtotal_kopecks >= 0),
  ADD COLUMN discount_kopecks numeric NOT NULL DEFAULT 0 CHECK (discount_kopecks >= 0 AND 2*discount_kopecks <= subtotal_kopecks),
  ADD COLUMN total_kopecks numeric GENERATED ALWAYS AS (subtotal_kopecks - discount_kopecks) STORED;
UPDATE orders o SET subtotal_kopecks = (
  SELECT coalesce(sum(i.price_kopecks::numeric * i.quantity), 0)
  FROM order_items i WHERE i.order_id=o.id
);
ALTER TABLE orders ALTER COLUMN subtotal_kopecks SET NOT NULL;
COMMIT;
