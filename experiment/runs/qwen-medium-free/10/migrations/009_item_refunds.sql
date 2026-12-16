ALTER TABLE order_items
  ADD COLUMN IF NOT EXISTS returned_quantity INTEGER NOT NULL DEFAULT 0;

ALTER TABLE order_items DROP CONSTRAINT IF EXISTS order_items_returned_quantity_check;
ALTER TABLE order_items ADD CONSTRAINT order_items_returned_quantity_check
  CHECK (returned_quantity >= 0 AND returned_quantity <= quantity);

CREATE TABLE IF NOT EXISTS refund_requests (
  id SERIAL PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  reason TEXT NOT NULL,
  amount_kopecks BIGINT NOT NULL CHECK (amount_kopecks > 0),
  currency TEXT NOT NULL CHECK (currency IN ('RUB', 'USD', 'EUR')),
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS refund_requests_order_id_idx ON refund_requests(order_id);

CREATE TABLE IF NOT EXISTS refund_items (
  id SERIAL PRIMARY KEY,
  refund_request_id INTEGER NOT NULL REFERENCES refund_requests(id) ON DELETE CASCADE,
  order_item_id INTEGER NOT NULL REFERENCES order_items(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0)
);

CREATE INDEX IF NOT EXISTS refund_items_request_idx ON refund_items(refund_request_id);

ALTER TABLE refunds
  ADD COLUMN IF NOT EXISTS refund_request_id INTEGER REFERENCES refund_requests(id);
