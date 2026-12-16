-- Второй способ оплаты (PayPal): способ оплаты, реквизиты PayPal,
-- статус pending для двухшагового платежа, плательщик и время изменения.

ALTER TABLE payments.payments
    ADD COLUMN customer_id         uuid,
    ADD COLUMN method              text,
    ADD COLUMN paypal_checkout_id  text,
    ADD COLUMN paypal_approval_url text,
    ADD COLUMN payer_email         text,
    ADD COLUMN updated_at          timestamptz;

-- Разовый перенос данных: у существующих (карточных) платежей плательщик — владелец заказа.
-- Миграции — инфраструктурный код, поэтому здесь допустимо прочитать схему orders.
UPDATE payments.payments AS p
   SET method      = 'card',
       updated_at  = p.created_at,
       customer_id = o.customer_id
  FROM orders.orders AS o
 WHERE o.id = p.order_id;

ALTER TABLE payments.payments
    ALTER COLUMN customer_id SET NOT NULL,
    ALTER COLUMN method      SET NOT NULL,
    ALTER COLUMN updated_at  SET NOT NULL,
    ALTER COLUMN card_brand  DROP NOT NULL,
    ALTER COLUMN card_last4  DROP NOT NULL;

ALTER TABLE payments.payments DROP CONSTRAINT IF EXISTS payments_status_check;

ALTER TABLE payments.payments
    ADD CONSTRAINT payments_status_check
        CHECK (status IN ('pending', 'succeeded', 'declined')),
    ADD CONSTRAINT payments_method_check
        CHECK (method IN ('card', 'paypal')),
    ADD CONSTRAINT payments_card_details
        CHECK (method <> 'card' OR (card_brand IS NOT NULL AND card_last4 IS NOT NULL)),
    ADD CONSTRAINT payments_paypal_details
        CHECK (method <> 'paypal' OR (paypal_checkout_id IS NOT NULL AND paypal_approval_url IS NOT NULL));

CREATE UNIQUE INDEX payments_paypal_checkout_key
    ON payments.payments (paypal_checkout_id) WHERE paypal_checkout_id IS NOT NULL;

CREATE INDEX payments_customer_idx ON payments.payments (customer_id, created_at DESC);
