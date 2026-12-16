BEGIN;

ALTER TABLE orders
    ADD COLUMN promo_code text CHECK (promo_code = 'SALE20'),
    ADD COLUMN discount_kopecks numeric NOT NULL DEFAULT 0 CHECK (discount_kopecks >= 0);

COMMIT;
