BEGIN;
ALTER TABLE orders ADD COLUMN refunded_amount bigint NOT NULL DEFAULT 0
  CHECK (refunded_amount BETWEEN 0 AND paid_amount);
ALTER TABLE order_items ADD COLUMN returned_quantity integer NOT NULL DEFAULT 0
  CHECK (returned_quantity BETWEEN 0 AND quantity);
CREATE TABLE order_returns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders,
  actor_id uuid NOT NULL REFERENCES users,
  items jsonb NOT NULL,
  amount bigint NOT NULL CHECK (amount >= 0),
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE refunds ADD COLUMN id uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN amount bigint;
-- Each earlier refund covered the full original payment.
ALTER TABLE refunds DROP CONSTRAINT IF EXISTS refund_reason_required;
UPDATE refunds r SET amount=p.amount FROM payments p WHERE p.id=r.payment_id;
ALTER TABLE refunds ADD CONSTRAINT refund_reason_required CHECK (reason IS NOT NULL) NOT VALID;
UPDATE orders o SET refunded_amount=t.amount FROM (
  SELECT p.order_id, sum(r.amount)::bigint AS amount
  FROM payments p JOIN refunds r ON r.payment_id=p.id GROUP BY p.order_id
) t WHERE o.id=t.order_id;
ALTER TABLE refunds DROP CONSTRAINT refunds_pkey;
ALTER TABLE refunds ALTER COLUMN payment_id SET NOT NULL,
  ALTER COLUMN amount SET NOT NULL, ADD CHECK (amount BETWEEN 1 AND 9007199254740991),
  ADD PRIMARY KEY (id);
CREATE INDEX refunds_by_payment ON refunds(payment_id);
COMMIT;
