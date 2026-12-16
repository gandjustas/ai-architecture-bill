BEGIN;

ALTER TABLE order_items
    ADD COLUMN returned_quantity integer NOT NULL DEFAULT 0 CHECK (returned_quantity BETWEEN 0 AND quantity);

UPDATE order_items i SET returned_quantity = i.quantity
FROM orders o WHERE o.id = i.order_id AND o.status = 'cancelled';

ALTER TABLE refunds DROP CONSTRAINT refunds_pkey;
ALTER TABLE refunds ALTER COLUMN payment_id SET NOT NULL;
ALTER TABLE refunds ADD COLUMN id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY;
CREATE INDEX refunds_payment_id_idx ON refunds(payment_id);

COMMIT;
