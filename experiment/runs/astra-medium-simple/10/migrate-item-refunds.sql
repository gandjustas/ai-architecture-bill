BEGIN;

ALTER TABLE order_items ADD COLUMN returned_quantity integer NOT NULL DEFAULT 0
  CHECK (returned_quantity BETWEEN 0 AND quantity);
UPDATE order_items i SET returned_quantity = quantity
FROM orders o WHERE o.id = i.order_id AND o.status = 'cancelled';

CREATE TABLE item_returns (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id integer NOT NULL REFERENCES orders(id),
  items jsonb NOT NULL,
  amount_kopecks numeric(38,0) NOT NULL CHECK (amount_kopecks >= 0),
  reason text NOT NULL
);

ALTER TABLE refunds DROP CONSTRAINT refunds_pkey;
ALTER TABLE refunds ADD COLUMN item_return_id bigint REFERENCES item_returns(id);
ALTER TABLE refunds ADD COLUMN id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY;
CREATE INDEX refunds_payment_id_idx ON refunds (payment_id);

CREATE VIEW payment_balances AS
SELECT p.*, coalesce(sum(r.amount_kopecks), 0) AS refunded_kopecks,
       p.amount_kopecks - coalesce(sum(r.amount_kopecks), 0) AS available_kopecks
FROM payments p LEFT JOIN refunds r ON r.payment_id = p.id GROUP BY p.id;

COMMIT;
