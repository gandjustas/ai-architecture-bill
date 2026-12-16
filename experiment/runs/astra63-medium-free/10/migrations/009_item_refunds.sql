BEGIN;
LOCK TABLE orders, payments, order_items IN ACCESS EXCLUSIVE MODE;
ALTER TABLE order_items ADD COLUMN returned_quantity integer NOT NULL DEFAULT 0
  CHECK (returned_quantity BETWEEN 0 AND quantity);
UPDATE order_items i SET returned_quantity = quantity
FROM orders o WHERE i.order_id = o.id AND o.status = 'cancelled';

CREATE TABLE order_refunds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders,
  kind text NOT NULL CHECK (kind IN ('items','cancellation')),
  reason text,
  amount_kopecks bigint NOT NULL CHECK (amount_kopecks BETWEEN 0 AND 9007199254740991),
  items jsonb NOT NULL DEFAULT '[]',
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX refunds_order ON order_refunds (order_id, created_at);

CREATE TABLE payment_refunds (
  refund_id text PRIMARY KEY,
  operation_id uuid NOT NULL REFERENCES order_refunds,
  payment_id text NOT NULL REFERENCES payments,
  amount_kopecks bigint NOT NULL CHECK (amount_kopecks BETWEEN 1 AND 9007199254740991),
  refunded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (operation_id, payment_id)
);
CREATE INDEX refunds_payment ON payment_refunds (payment_id);

INSERT INTO order_refunds(order_id, kind, reason, amount_kopecks, created_at)
SELECT o.id, 'cancellation', o.cancellation_reason, sum(p.amount_kopecks), min(p.refunded_at)
FROM orders o JOIN payments p ON p.order_id = o.id
WHERE p.refund_id IS NOT NULL GROUP BY o.id;

INSERT INTO payment_refunds(refund_id, operation_id, payment_id, amount_kopecks, refunded_at)
SELECT p.refund_id, r.id, p.payment_id, p.amount_kopecks, p.refunded_at
FROM payments p JOIN order_refunds r ON r.order_id = p.order_id WHERE p.refund_id IS NOT NULL;

ALTER TABLE payments DROP COLUMN refund_id, DROP COLUMN refunded_at;

CREATE VIEW payment_balances AS
SELECT p.*, r.refunded_kopecks, r.refunds,
  CASE WHEN r.refunded_kopecks = p.amount_kopecks THEN r.last_id END AS refund_id,
  CASE WHEN r.refunded_kopecks = p.amount_kopecks THEN r.last_time END AS refunded_at,
  r.last_reason AS refund_reason
FROM payments p
CROSS JOIN LATERAL (
  SELECT coalesce(sum(f.amount_kopecks), 0)::bigint AS refunded_kopecks,
    (array_agg(f.refund_id ORDER BY f.refunded_at DESC, f.refund_id DESC))[1] AS last_id,
    max(f.refunded_at) AS last_time,
    (array_agg(o.reason ORDER BY f.refunded_at DESC, f.refund_id DESC))[1] AS last_reason,
    coalesce(json_agg(json_build_object(
      'refund_id', f.refund_id, 'operation_id', f.operation_id, 'amount_kopecks', f.amount_kopecks,
      'refunded_at', f.refunded_at, 'reason', o.reason
    ) ORDER BY f.refunded_at, f.refund_id), '[]'::json) AS refunds
  FROM payment_refunds f JOIN order_refunds o ON o.id = f.operation_id
  WHERE f.payment_id = p.payment_id
) r;

COMMIT;
