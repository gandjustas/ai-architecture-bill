BEGIN;

ALTER TABLE orders
  ADD COLUMN subtotal_kopecks bigint,
  ADD COLUMN discount_kopecks bigint,
  ADD COLUMN promo_code text CHECK (promo_code = 'SALE20');

-- Старые отмены не имеют причины. Сохраняем их при заполнении новых полей.
ALTER TABLE orders DROP CONSTRAINT orders_cancellation_reason;

UPDATE orders SET subtotal_kopecks = total_kopecks, discount_kopecks = 0;

ALTER TABLE orders
  ALTER COLUMN subtotal_kopecks SET NOT NULL,
  ALTER COLUMN discount_kopecks SET NOT NULL,
  ADD CHECK (subtotal_kopecks BETWEEN 1 AND 9007199254740991),
  ADD CHECK (discount_kopecks BETWEEN 0 AND subtotal_kopecks / 2),
  ADD CONSTRAINT orders_total_after_discount CHECK (total_kopecks = subtotal_kopecks - discount_kopecks),
  ADD CONSTRAINT orders_cancellation_reason CHECK (
    (status = 'cancelled') = (cancellation_reason IS NOT NULL)
    AND length(trim(cancellation_reason)) BETWEEN 1 AND 500
  ) NOT VALID;

COMMIT;
