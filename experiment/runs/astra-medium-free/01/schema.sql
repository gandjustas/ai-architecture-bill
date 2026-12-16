BEGIN;
CREATE TABLE users (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  role text NOT NULL DEFAULT 'customer' CHECK (role IN ('customer','admin'))
);
CREATE TABLE sessions (
  digest text PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE TABLE products (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name text NOT NULL,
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
  user_id integer NOT NULL REFERENCES users(id),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  payment_ref uuid UNIQUE,
  payment_method text CHECK (payment_method IN ('card','paypal')),
  CHECK ((status = 'paid') = (payment_method IS NOT NULL)),
  CHECK ((status = 'paid') = (payment_ref IS NOT NULL))
);
CREATE INDEX orders_user_id_idx ON orders(user_id,id);
CREATE TABLE order_items (
  order_id integer NOT NULL REFERENCES orders(id),
  product_id integer NOT NULL REFERENCES products(id),
  name text NOT NULL,
  price_kopecks integer NOT NULL CHECK (price_kopecks >= 0),
  quantity integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (order_id, product_id)
);
INSERT INTO products(name,price_kopecks,stock) VALUES
  ('Блокнот',34900,20), ('Ручка',7900,50), ('Папка',15900,15);
COMMIT;
