BEGIN;
CREATE TYPE currency_code AS ENUM ('RUB', 'USD', 'EUR');
ALTER TABLE products ADD COLUMN currency currency_code NOT NULL DEFAULT 'RUB';
ALTER TABLE orders ADD COLUMN currency currency_code NOT NULL DEFAULT 'RUB',
  ADD UNIQUE (id, currency);
ALTER TABLE payments ADD COLUMN currency currency_code NOT NULL DEFAULT 'RUB',
  ADD UNIQUE (order_id, currency),
  ADD FOREIGN KEY (order_id, currency) REFERENCES orders(id, currency);
ALTER TABLE refunds ADD COLUMN currency currency_code NOT NULL DEFAULT 'RUB',
  ADD FOREIGN KEY (order_id, currency) REFERENCES payments(order_id, currency);
COMMIT;
