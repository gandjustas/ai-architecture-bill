-- Многовалютность: RUB, USD, EUR. Суммы — в минимальных единицах валюты
-- (колонки *_kopecks содержат копейки/центы/евроценты в зависимости от currency).
-- Существующие данные считаются рублёвыми.

ALTER TABLE products ADD COLUMN currency TEXT NOT NULL DEFAULT 'RUB'
    CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE products ALTER COLUMN currency DROP DEFAULT;

-- Валюта заказа фиксируется при оформлении; все позиции заказа в ней.
ALTER TABLE orders ADD COLUMN currency TEXT NOT NULL DEFAULT 'RUB'
    CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE orders ALTER COLUMN currency DROP DEFAULT;

ALTER TABLE payments ADD COLUMN currency TEXT NOT NULL DEFAULT 'RUB'
    CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE payments ALTER COLUMN currency DROP DEFAULT;

ALTER TABLE refunds ADD COLUMN currency TEXT NOT NULL DEFAULT 'RUB'
    CHECK (currency IN ('RUB', 'USD', 'EUR'));
ALTER TABLE refunds ALTER COLUMN currency DROP DEFAULT;

-- Платёж и возврат обязаны быть в валюте заказа.
CREATE OR REPLACE FUNCTION check_money_currency_matches_order() RETURNS trigger AS $$
BEGIN
    IF NEW.currency <> (SELECT currency FROM orders WHERE id = NEW.order_id) THEN
        RAISE EXCEPTION '% currency % does not match order % currency', TG_TABLE_NAME, NEW.currency, NEW.order_id
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER payments_currency_matches_order
    BEFORE INSERT OR UPDATE OF currency, order_id ON payments
    FOR EACH ROW EXECUTE FUNCTION check_money_currency_matches_order();

CREATE TRIGGER refunds_currency_matches_order
    BEFORE INSERT OR UPDATE OF currency, order_id ON refunds
    FOR EACH ROW EXECUTE FUNCTION check_money_currency_matches_order();
