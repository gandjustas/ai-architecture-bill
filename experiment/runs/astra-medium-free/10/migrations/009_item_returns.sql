BEGIN;
LOCK TABLE orders,payments IN ACCESS EXCLUSIVE MODE;
ALTER TABLE order_items ADD COLUMN returned_quantity integer NOT NULL DEFAULT 0 CHECK (returned_quantity BETWEEN 0 AND quantity);
UPDATE order_items i SET returned_quantity=quantity FROM orders o WHERE i.order_id=o.id AND o.status='cancelled';
DROP VIEW order_payment_summary;
ALTER TABLE payments RENAME COLUMN refund_ref TO legacy_ref;
CREATE TABLE item_returns (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id integer NOT NULL REFERENCES orders(id),
  items jsonb NOT NULL,
  amount_kopecks numeric NOT NULL CHECK (amount_kopecks >= 0),
  reason text NOT NULL,
  request_key text,
  UNIQUE (order_id,request_key)
);
CREATE TABLE payment_refunds (
  refund_ref text PRIMARY KEY,
  payment_id bigint NOT NULL REFERENCES payments(id),
  return_id bigint REFERENCES item_returns(id),
  amount_kopecks numeric NOT NULL CHECK (amount_kopecks >= 0),
  reason text
);
CREATE INDEX payment_refunds_payment_idx ON payment_refunds(payment_id);
INSERT INTO payment_refunds(refund_ref,payment_id,amount_kopecks,reason)
SELECT p.legacy_ref,p.id,p.amount_kopecks,o.cancellation_reason FROM payments p
JOIN orders o ON o.id=p.order_id WHERE p.legacy_ref IS NOT NULL;
ALTER TABLE payments DROP COLUMN legacy_ref;
CREATE VIEW payment_details AS
SELECT p.*, r.refund_amount_kopecks,r.refund_ref,r.refunds
FROM payments p LEFT JOIN LATERAL (
  SELECT sum(f.amount_kopecks) AS refund_amount_kopecks,
    CASE WHEN count(*)=1 THEN min(f.refund_ref) END AS refund_ref,
    jsonb_agg(jsonb_build_object('refund_ref',f.refund_ref,'return_id',f.return_id::text,
      'amount_kopecks',f.amount_kopecks::text,'reason',f.reason) ORDER BY f.refund_ref) AS refunds
  FROM payment_refunds f WHERE f.payment_id=p.id
) r ON true;
CREATE VIEW order_payment_summary AS
SELECT order_id, sum(amount_kopecks) AS paid_kopecks,
  sum(refund_amount_kopecks) AS refund_amount_kopecks,
  CASE WHEN count(*)=1 THEN min(payment_ref::text) END AS payment_ref,
  CASE WHEN count(*)=1 THEN min(payment_method) END AS payment_method,
  CASE WHEN count(*)=1 THEN min(refund_ref) END AS refund_ref,
  jsonb_agg(jsonb_build_object('payment_ref',payment_ref,'payment_method',payment_method,
    'amount_kopecks',amount_kopecks::text,'refund_ref',refund_ref,'refunds',coalesce(refunds,'[]'::jsonb)) ORDER BY id) AS payments
FROM payment_details GROUP BY order_id;
COMMIT;
