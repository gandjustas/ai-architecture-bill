BEGIN;
CREATE TABLE users (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email text NOT NULL UNIQUE,
  region text NOT NULL CHECK (btrim(region) <> ''),
  password_hash text NOT NULL,
  role text NOT NULL DEFAULT 'customer' CHECK (role IN ('customer','manager','support','admin'))
);
CREATE TABLE sessions (
  digest text PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE TABLE products (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name text NOT NULL,
  currency text NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB','USD','EUR')),
  price_kopecks integer NOT NULL CHECK (price_kopecks >= 0),
  stock integer NOT NULL CHECK (stock >= 0)
);
CREATE TABLE cart_items (
  user_id integer NOT NULL REFERENCES users(id),
  product_id integer NOT NULL REFERENCES products(id),
  quantity integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (user_id, product_id)
);
CREATE TABLE orders (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  delivery_address jsonb NOT NULL,
  delivery_region text GENERATED ALWAYS AS (delivery_address->>'region') STORED,
  CHECK (delivery_region IS NOT NULL AND btrim(delivery_region) <> ''),
  currency text NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB','USD','EUR')),
  user_id integer NOT NULL REFERENCES users(id),
  status text NOT NULL DEFAULT 'pending',
  promo_code text,
  subtotal_kopecks numeric NOT NULL CHECK (subtotal_kopecks >= 0),
  discount_kopecks numeric NOT NULL DEFAULT 0 CHECK (discount_kopecks >= 0 AND 2*discount_kopecks <= subtotal_kopecks),
  total_kopecks numeric GENERATED ALWAYS AS (subtotal_kopecks - discount_kopecks) STORED,
  assembly_started boolean NOT NULL DEFAULT false CHECK (NOT assembly_started OR status <> 'cancelled'),
  cancellation_reason text CHECK (status = 'cancelled' AND btrim(cancellation_reason) <> '' OR cancellation_reason IS NULL),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT orders_lifecycle CHECK (status IN ('pending','paid','delivered','cancelled'))
);
CREATE TABLE payments (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id integer NOT NULL REFERENCES orders(id),
  payment_ref uuid NOT NULL UNIQUE,
  payment_method text NOT NULL CHECK (payment_method IN ('card','paypal')),
  amount_kopecks numeric NOT NULL CHECK (amount_kopecks >= 0 AND amount_kopecks=trunc(amount_kopecks)),
  request_key text,
  UNIQUE (order_id, request_key)
);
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
CREATE TABLE cancellation_notifications (
  order_id integer PRIMARY KEY REFERENCES orders(id),
  recipient_email text NOT NULL,
  message text NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX orders_user_id_idx ON orders(user_id,id);
CREATE INDEX orders_delivery_region_idx ON orders(delivery_region,id);
CREATE TABLE order_items (
  order_id integer NOT NULL REFERENCES orders(id),
  product_id integer NOT NULL REFERENCES products(id),
  name text NOT NULL,
  price_kopecks integer NOT NULL CHECK (price_kopecks >= 0),
  quantity integer NOT NULL CHECK (quantity > 0),
  returned_quantity integer NOT NULL DEFAULT 0 CHECK (returned_quantity BETWEEN 0 AND quantity),
  PRIMARY KEY (order_id, product_id)
);
INSERT INTO products(name,price_kopecks,stock) VALUES
  ('Блокнот',34900,20), ('Ручка',7900,50), ('Папка',15900,15);
INSERT INTO products(name,price_kopecks,currency,stock) VALUES
  ('Альбом',650,'USD',10), ('Пенал',890,'EUR',12);
COMMIT;
