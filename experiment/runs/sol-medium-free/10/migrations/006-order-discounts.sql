BEGIN;

ALTER TABLE orders
    ADD COLUMN subtotal_minor bigint CHECK (subtotal_minor BETWEEN 0 AND 9007199254740991),
    ADD COLUMN discount_minor bigint NOT NULL DEFAULT 0,
    ADD COLUMN promo_code text CHECK (promo_code = 'SALE20');

UPDATE orders SET subtotal_minor = total_minor;

ALTER TABLE orders
    ALTER COLUMN subtotal_minor SET NOT NULL,
    ADD CONSTRAINT order_discount_check CHECK (
        discount_minor BETWEEN 0 AND subtotal_minor / 2
        AND total_minor = subtotal_minor - discount_minor
    );

COMMIT;
