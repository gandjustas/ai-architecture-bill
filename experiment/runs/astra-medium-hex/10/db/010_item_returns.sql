BEGIN;
ALTER TABLE order_items ADD COLUMN returned_quantity integer NOT NULL DEFAULT 0
  CHECK (returned_quantity BETWEEN 0 AND quantity);
CREATE TABLE order_returns (
  id uuid PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders(id),
  items jsonb NOT NULL,
  amount_kopecks bigint NOT NULL CHECK (amount_kopecks >= 0),
  reason text NOT NULL,
  request_key text,
  UNIQUE (order_id, request_key)
);

-- Keep the existing foreign key to the original capture amount and currency.
ALTER TABLE refunds RENAME COLUMN amount_kopecks TO captured_amount_kopecks;
ALTER TABLE refunds DROP CONSTRAINT refunds_reason_required,
  DROP CONSTRAINT refunds_pkey,
  ADD COLUMN amount_kopecks bigint,
  ADD COLUMN return_id uuid REFERENCES order_returns(id);
UPDATE refunds SET amount_kopecks=captured_amount_kopecks;
ALTER TABLE refunds ALTER COLUMN amount_kopecks SET NOT NULL,
  ADD CHECK (amount_kopecks BETWEEN 0 AND captured_amount_kopecks),
  ADD UNIQUE (return_id, payment_reference),
  ADD CONSTRAINT refunds_reason_required CHECK (reason IS NOT NULL AND btrim(reason) <> '') NOT VALID;
CREATE INDEX refunds_by_payment ON refunds(payment_reference);
COMMIT;
