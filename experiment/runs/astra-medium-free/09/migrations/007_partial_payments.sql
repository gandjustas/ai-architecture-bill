BEGIN;
LOCK TABLE orders IN ACCESS EXCLUSIVE MODE;
CREATE TABLE payments (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id integer NOT NULL REFERENCES orders(id),
  payment_ref uuid NOT NULL UNIQUE,
  payment_method text NOT NULL CHECK (payment_method IN ('card','paypal')),
  amount_kopecks numeric NOT NULL CHECK (amount_kopecks >= 0 AND amount_kopecks=trunc(amount_kopecks)),
  request_key text,
  refund_ref text UNIQUE,
  UNIQUE (order_id, request_key)
);
CREATE VIEW order_payment_summary AS
SELECT order_id, sum(amount_kopecks) AS paid_kopecks,
  sum(amount_kopecks) FILTER (WHERE refund_ref IS NOT NULL) AS refund_amount_kopecks,
  CASE WHEN count(*)=1 THEN min(payment_ref::text) END AS payment_ref,
  CASE WHEN count(*)=1 THEN min(payment_method) END AS payment_method,
  CASE WHEN count(*)=1 THEN min(refund_ref) END AS refund_ref,
  jsonb_agg(jsonb_build_object('payment_ref',payment_ref,'payment_method',payment_method,
    'amount_kopecks',amount_kopecks::text,'refund_ref',refund_ref) ORDER BY id) AS payments
FROM payments GROUP BY order_id;
INSERT INTO payments(order_id,payment_ref,payment_method,amount_kopecks,refund_ref)
SELECT id,payment_ref,payment_method,coalesce(refund_amount_kopecks,total_kopecks),refund_ref
FROM orders WHERE payment_ref IS NOT NULL;
ALTER TABLE orders DROP CONSTRAINT orders_lifecycle,
  DROP COLUMN payment_ref, DROP COLUMN payment_method, DROP COLUMN refund_ref, DROP COLUMN refund_amount_kopecks,
  ADD CONSTRAINT orders_lifecycle CHECK (status IN ('pending','paid','delivered','cancelled'));
COMMIT;
