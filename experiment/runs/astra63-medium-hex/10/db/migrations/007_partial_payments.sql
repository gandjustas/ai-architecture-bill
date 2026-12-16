BEGIN;
ALTER TABLE orders ADD COLUMN paid_amount bigint NOT NULL DEFAULT 0;
UPDATE orders o SET paid_amount = p.amount FROM payments p WHERE p.order_id = o.id;
ALTER TABLE orders ADD CHECK (paid_amount BETWEEN 0 AND total),
  ADD CHECK (status = 'cancelled' OR (status = 'pending') = (paid_amount < total));
-- Existing refunds identify their payment by the formerly unique order ID.
ALTER TABLE payments ADD COLUMN id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE refunds ADD COLUMN payment_id uuid;
-- Legacy rows from before 005 may lack a reason. Restore the new-row rule after backfill.
ALTER TABLE refunds DROP CONSTRAINT IF EXISTS refund_reason_required;
UPDATE refunds r SET payment_id = p.id FROM payments p WHERE p.order_id = r.order_id;
ALTER TABLE refunds ADD CONSTRAINT refund_reason_required CHECK (reason IS NOT NULL) NOT VALID;
ALTER TABLE refunds DROP COLUMN order_id, ALTER COLUMN payment_id SET NOT NULL;
ALTER TABLE payments DROP CONSTRAINT payments_pkey,
  DROP CONSTRAINT payments_order_id_currency_key,
  DROP CONSTRAINT payments_order_id_amount_currency_fkey;
ALTER TABLE orders DROP CONSTRAINT orders_id_total_currency_key,
  ADD UNIQUE (id,currency);
ALTER TABLE payments ALTER COLUMN order_id SET NOT NULL,
  ADD PRIMARY KEY (id), ADD UNIQUE (id,currency),
  ADD FOREIGN KEY (order_id,currency) REFERENCES orders(id,currency);
CREATE INDEX payments_by_order ON payments(order_id);
ALTER TABLE refunds ADD PRIMARY KEY (payment_id),
  ADD FOREIGN KEY (payment_id,currency) REFERENCES payments(id,currency);
COMMIT;
