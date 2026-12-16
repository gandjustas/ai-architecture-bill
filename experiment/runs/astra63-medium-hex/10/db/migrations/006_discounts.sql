BEGIN;
ALTER TABLE orders ADD COLUMN subtotal bigint,
  ADD COLUMN discount bigint,
  ADD COLUMN promo_code text;
UPDATE orders SET subtotal = total, discount = 0;
ALTER TABLE orders ALTER COLUMN subtotal SET NOT NULL,
  ALTER COLUMN discount SET NOT NULL,
  ADD CHECK (subtotal BETWEEN 1 AND 9007199254740991),
  ADD CHECK (discount BETWEEN 0 AND subtotal / 2),
  ADD CHECK (total = subtotal - discount);
COMMIT;
