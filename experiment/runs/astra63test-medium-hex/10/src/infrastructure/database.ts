import { Pool } from "pg";
import { PgOrders } from "../orders/infrastructure/postgres.js";
import { PgProducts } from "../catalog/infrastructure/postgres.js";
import { Catalog } from "../catalog/service.js";
import type { UnitOfWork, OrdersRepository } from "../orders/ports.js";
import type { Inventory } from "../catalog/ports.js";
export function database(options?: string) {
  if (!process.env.DATABASE_URL) throw Error("DATABASE_URL required");
  return new Pool({ connectionString: process.env.DATABASE_URL, options });
}
export async function initialize(db: Pool) {
  await db.query(`
CREATE TABLE IF NOT EXISTS users(
 id serial PRIMARY KEY,email text UNIQUE NOT NULL, hash text NOT NULL,role text NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions(
 digest text PRIMARY KEY,user_id integer NOT NULL REFERENCES users,expires_at timestamptz NOT NULL DEFAULT now()+interval '24 hours'
);
CREATE TABLE IF NOT EXISTS products(
 id serial PRIMARY KEY,name text NOT NULL,price_kopecks integer NOT NULL CHECK(price_kopecks>0),stock integer NOT NULL CHECK(stock>=0)
);
CREATE TABLE IF NOT EXISTS cart_items(
 buyer_id integer REFERENCES users,product_id integer REFERENCES products, quantity integer NOT NULL CHECK(quantity>0),PRIMARY KEY(buyer_id,product_id)
);
CREATE TABLE IF NOT EXISTS orders(
 id serial PRIMARY KEY,buyer_id integer NOT NULL REFERENCES users,items jsonb NOT NULL,
 status text NOT NULL CHECK(status IN ('pending','paid','cancelled','delivered')),
 payment_method text CHECK(payment_method IN ('card','paypal')),
 refund jsonb CHECK(refund IS NULL OR status='cancelled'),
 total_kopecks bigint NOT NULL CHECK(total_kopecks BETWEEN 1 AND 9007199254740991)
);
CREATE INDEX IF NOT EXISTS orders_buyer ON orders(buyer_id,id);
DO $migration$
BEGIN
 IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='users'::regclass AND conname='users_role_v2_check') THEN
   ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check,
     ADD CONSTRAINT users_role_v2_check CHECK(role IN ('buyer','admin','manager','support'));
 END IF;
 IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='orders'::regclass AND attname='payment_method' AND NOT attisdropped) THEN
   ALTER TABLE orders
     DROP CONSTRAINT orders_status_check,
     ADD CONSTRAINT orders_status_check CHECK(status IN ('pending','paid','cancelled','delivered')),
     ADD COLUMN payment_method text CHECK(payment_method IN ('card','paypal')),
     ADD COLUMN refund jsonb CHECK(refund IS NULL OR status='cancelled');
 END IF;
 ALTER TABLE products ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'RUB' CHECK(currency IN ('RUB','USD','EUR'));
 IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='orders'::regclass AND attname='currency' AND NOT attisdropped) THEN
   ALTER TABLE orders ADD COLUMN currency text NOT NULL DEFAULT 'RUB' CHECK(currency IN ('RUB','USD','EUR'));
   UPDATE orders SET
     items=(SELECT jsonb_agg(item || '{"currency":"RUB"}'::jsonb ORDER BY pos)
            FROM jsonb_array_elements(items) WITH ORDINALITY AS lines(item,pos)),
     refund=refund || '{"currency":"RUB"}'::jsonb;
 END IF;
END $migration$;
ALTER TABLE orders
 ADD COLUMN IF NOT EXISTS assembly_started boolean NOT NULL DEFAULT false CHECK(NOT assembly_started OR status <> 'cancelled'),
 ADD COLUMN IF NOT EXISTS cancellation_reason text CHECK(cancellation_reason IS NULL OR status='cancelled'),
 ADD COLUMN IF NOT EXISTS promo_code text,
 ADD COLUMN IF NOT EXISTS discount_kopecks bigint NOT NULL DEFAULT 0 CHECK(discount_kopecks BETWEEN 0 AND total_kopecks);
DO $payments$
BEGIN
 IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='orders'::regclass AND attname='payments' AND NOT attisdropped) THEN
   ALTER TABLE orders ADD COLUMN payments jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(payments)='array');
   UPDATE orders SET payments=jsonb_build_array(jsonb_build_object(
     'id',id::text,'method',payment_method,'amountKopecks',total_kopecks,
     'currency',currency,'refund',refund))
   WHERE status IN ('paid','delivered') OR refund IS NOT NULL;
 END IF;
END $payments$;
ALTER TABLE users ADD COLUMN IF NOT EXISTS region text CHECK(btrim(region)<>'');
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_address jsonb;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_region text
 GENERATED ALWAYS AS (delivery_address->>'region') STORED;
CREATE INDEX IF NOT EXISTS orders_region ON orders(delivery_region,id);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS item_returns jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(item_returns)='array');
`);
}
export class PgWork implements UnitOfWork {
  constructor(private db: Pool) {}
  async run<T>(
    operation: (repo: OrdersRepository, inventory: Inventory) => Promise<T>,
  ) {
    const client = await this.db.connect();
    try {
      await client.query("BEGIN");
      const result = await operation(
        new PgOrders(client),
        new Catalog(new PgProducts(client)),
      );
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
}
