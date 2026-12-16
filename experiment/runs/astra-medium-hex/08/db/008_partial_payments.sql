BEGIN;
ALTER TABLE refunds DROP CONSTRAINT refunds_reason_required,
  ADD COLUMN payment_reference uuid;
UPDATE refunds r SET payment_reference = p.reference
  FROM payments p WHERE p.order_id = r.order_id;
ALTER TABLE refunds DROP CONSTRAINT refunds_order_id_fkey,
  DROP CONSTRAINT refunds_order_id_currency_fkey,
  DROP CONSTRAINT refunds_pkey;
ALTER TABLE payments DROP CONSTRAINT payments_pkey,
  DROP CONSTRAINT payments_reference_key,
  DROP CONSTRAINT payments_order_id_currency_key,
  ADD PRIMARY KEY (reference),
  ADD UNIQUE (reference, order_id, currency, amount_kopecks),
  ADD COLUMN request_key text,
  ADD UNIQUE (order_id, request_key);
ALTER TABLE refunds ADD PRIMARY KEY (payment_reference),
  ADD FOREIGN KEY (payment_reference, order_id, currency, amount_kopecks)
    REFERENCES payments(reference, order_id, currency, amount_kopecks),
  ADD CONSTRAINT refunds_reason_required CHECK (reason IS NOT NULL AND btrim(reason) <> '') NOT VALID;
COMMIT;
