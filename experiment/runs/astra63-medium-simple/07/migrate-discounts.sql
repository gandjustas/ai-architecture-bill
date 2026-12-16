BEGIN;

ALTER TABLE orders
    ADD COLUMN promo_code text,
    ADD COLUMN discount_minor bigint NOT NULL DEFAULT 0,
    ADD COLUMN total_minor bigint;

-- Сохраняем исходную стоимость ранее оформленных заказов.
UPDATE orders o SET total_minor = (
    SELECT sum(i.price_minor::bigint * i.quantity)
    FROM order_items i WHERE i.order_id = o.id
);

ALTER TABLE orders
    ALTER COLUMN total_minor SET NOT NULL,
    ADD CHECK (total_minor > 0),
    ADD CHECK (discount_minor BETWEEN 0 AND total_minor);

COMMIT;
