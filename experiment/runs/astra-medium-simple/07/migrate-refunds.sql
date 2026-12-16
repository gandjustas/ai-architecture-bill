BEGIN;

ALTER TABLE orders DROP CONSTRAINT orders_status_check;
ALTER TABLE orders ADD CHECK (status IN ('unpaid', 'paid', 'delivered', 'cancelled'));
ALTER TABLE orders ADD COLUMN payment_method text CHECK (payment_method IN ('card', 'paypal'));

CREATE TABLE refunds (
  order_id integer PRIMARY KEY REFERENCES orders(id),
  provider text NOT NULL CHECK (provider IN ('card', 'paypal')),
  provider_ref text NOT NULL UNIQUE,
  amount_kopecks numeric NOT NULL CHECK (amount_kopecks >= 0 AND amount_kopecks = trunc(amount_kopecks))
);

-- Почтовый ящик заглушки: одно уведомление об отмене на заказ.
CREATE TABLE cancellation_notifications (
  order_id integer PRIMARY KEY REFERENCES orders(id),
  recipient text NOT NULL,
  message text NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now()
);

COMMIT;
