import { Pool, type PoolClient } from 'pg';

export type Queryable = Pick<PoolClient, 'query'>;

export function database(connectionString: string, schema = 'shop_orders'): Pool {
  validateSchema(schema);
  return new Pool({ connectionString, options: `-c search_path=${schema}` });
}

function validateSchema(schema: string): void {
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(schema)) throw new Error('Invalid database schema name');
}

export async function inTransaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let broken = false;
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      broken = true;
    }
    throw error;
  } finally {
    client.release(broken);
  }
}

const initialSchema = `
  CREATE TABLE users (
    id uuid PRIMARY KEY,
    email text NOT NULL UNIQUE,
    password_hash text NOT NULL,
    role text NOT NULL CHECK (role IN ('customer', 'admin'))
  );
  CREATE TABLE sessions (
    token_hash text PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users(id),
    expires_at timestamptz NOT NULL
  );
  CREATE TABLE products (
    id uuid PRIMARY KEY,
    name text NOT NULL,
    price_kopecks integer NOT NULL CHECK (price_kopecks >= 0),
    stock integer NOT NULL CHECK (stock >= 0)
  );
  CREATE TABLE carts (
    customer_id uuid PRIMARY KEY
  );
  CREATE TABLE cart_items (
    customer_id uuid NOT NULL REFERENCES carts(customer_id),
    product_id uuid NOT NULL,
    quantity integer NOT NULL CHECK (quantity > 0),
    PRIMARY KEY (customer_id, product_id)
  );
  CREATE TABLE orders (
    id uuid PRIMARY KEY,
    customer_id uuid NOT NULL,
    status text NOT NULL CHECK (status IN ('pending_payment', 'paid', 'cancelled')),
    total_kopecks bigint NOT NULL CHECK (total_kopecks BETWEEN 0 AND 9007199254740991),
    created_at timestamptz NOT NULL
  );
  CREATE INDEX orders_customer_created_idx ON orders (customer_id, created_at DESC, id);
  CREATE TABLE order_items (
    order_id uuid NOT NULL REFERENCES orders(id),
    product_id uuid NOT NULL,
    name text NOT NULL,
    unit_price_kopecks integer NOT NULL CHECK (unit_price_kopecks >= 0),
    quantity integer NOT NULL CHECK (quantity > 0),
    PRIMARY KEY (order_id, product_id)
  );
  CREATE TABLE payments (
    order_id uuid PRIMARY KEY,
    amount_kopecks bigint NOT NULL CHECK (amount_kopecks BETWEEN 0 AND 9007199254740991),
    reference text NOT NULL UNIQUE
  );
`;

const migrations = [
  { version: 1, sql: initialSchema },
  {
    version: 2,
    sql: `ALTER TABLE payments ADD COLUMN method text NOT NULL DEFAULT 'card'
          CHECK (method IN ('card', 'paypal'))`,
  },
  {
    version: 3,
    sql: `
      ALTER TABLE orders DROP CONSTRAINT orders_status_check,
        ADD CONSTRAINT orders_status_check CHECK (status IN ('pending_payment', 'paid', 'delivered', 'cancelled'));
      CREATE TABLE refunds (
        order_id uuid PRIMARY KEY REFERENCES payments(order_id),
        amount_kopecks bigint NOT NULL CHECK (amount_kopecks BETWEEN 0 AND 9007199254740991),
        reference text NOT NULL UNIQUE
      );
      CREATE TABLE order_cancellation_notifications (
        order_id uuid PRIMARY KEY REFERENCES orders(id),
        customer_id uuid NOT NULL,
        refunded boolean NOT NULL,
        sent_at timestamptz NOT NULL DEFAULT now()
      );
    `,
  },
  {
    version: 4,
    sql: `
      ALTER TABLE products RENAME COLUMN price_kopecks TO price_minor_units;
      ALTER TABLE orders RENAME COLUMN total_kopecks TO total_minor_units;
      ALTER TABLE order_items RENAME COLUMN unit_price_kopecks TO unit_price_minor_units;
      ALTER TABLE payments RENAME COLUMN amount_kopecks TO amount_minor_units;
      ALTER TABLE refunds RENAME COLUMN amount_kopecks TO amount_minor_units;

      ALTER TABLE products ADD COLUMN currency text NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR'));
      ALTER TABLE orders ADD COLUMN currency text NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR'));
      ALTER TABLE payments ADD COLUMN currency text NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR'));
      ALTER TABLE refunds ADD COLUMN currency text NOT NULL DEFAULT 'RUB' CHECK (currency IN ('RUB', 'USD', 'EUR'));
    `,
  },
  {
    version: 5,
    sql: `ALTER TABLE users DROP CONSTRAINT users_role_check,
          ADD CONSTRAINT users_role_check CHECK (role IN ('customer', 'admin', 'manager', 'support'))`,
  },
  {
    version: 6,
    sql: `
      ALTER TABLE orders ADD COLUMN assembly_started boolean NOT NULL DEFAULT false;
      ALTER TABLE refunds ADD COLUMN reason text;
      ALTER TABLE order_cancellation_notifications ADD COLUMN reason text;
    `,
  },
  {
    version: 7,
    sql: `
      ALTER TABLE orders
        ADD COLUMN subtotal_minor_units bigint,
        ADD COLUMN discount_minor_units bigint NOT NULL DEFAULT 0,
        ADD COLUMN promo_code text;
      UPDATE orders SET subtotal_minor_units = total_minor_units;
      ALTER TABLE orders
        ALTER COLUMN subtotal_minor_units SET NOT NULL,
        ADD CONSTRAINT orders_pricing_check CHECK (
          subtotal_minor_units BETWEEN 0 AND 9007199254740991
          AND discount_minor_units BETWEEN 0 AND subtotal_minor_units / 2
          AND total_minor_units = subtotal_minor_units - discount_minor_units
        );
    `,
  },
  {
    version: 8,
    sql: `
      ALTER TABLE payments ADD COLUMN id uuid;
      UPDATE payments SET id = order_id;
      ALTER TABLE refunds ADD COLUMN payment_id uuid;
      UPDATE refunds SET payment_id = order_id;
      ALTER TABLE refunds DROP CONSTRAINT refunds_order_id_fkey, DROP CONSTRAINT refunds_pkey;
      ALTER TABLE payments DROP CONSTRAINT payments_pkey,
        ADD PRIMARY KEY (id), ADD UNIQUE (order_id, id);
      ALTER TABLE refunds ADD PRIMARY KEY (payment_id),
        ADD FOREIGN KEY (order_id, payment_id) REFERENCES payments (order_id, id);
      CREATE INDEX refunds_order_id_idx ON refunds (order_id);

      ALTER TABLE orders ADD COLUMN paid_minor_units bigint NOT NULL DEFAULT 0;
      UPDATE orders SET paid_minor_units = total_minor_units WHERE status IN ('paid', 'delivered');
      ALTER TABLE orders ADD CONSTRAINT orders_paid_amount_check CHECK (
        CASE status
          WHEN 'pending_payment' THEN paid_minor_units BETWEEN 0 AND total_minor_units
            AND (paid_minor_units = 0 OR paid_minor_units < total_minor_units)
          WHEN 'cancelled' THEN paid_minor_units = 0
          ELSE paid_minor_units = total_minor_units
        END
      );
    `,
  },
  {
    version: 9,
    sql: `
      ALTER TABLE users ADD COLUMN region text;
      ALTER TABLE orders
        ADD COLUMN delivery_region text,
        ADD COLUMN delivery_address_line text,
        ADD CONSTRAINT orders_delivery_address_check CHECK (
          (delivery_region IS NULL) = (delivery_address_line IS NULL)
        );
      CREATE INDEX orders_delivery_region_created_idx ON orders (delivery_region, created_at DESC, id);
    `,
  },
  {
    version: 10,
    sql: `
      ALTER TABLE payments ADD COLUMN sequence_no bigint GENERATED ALWAYS AS IDENTITY;
      ALTER TABLE refunds ADD COLUMN refund_id uuid;
      UPDATE refunds SET refund_id = payment_id;
      ALTER TABLE refunds DROP CONSTRAINT refunds_pkey, ADD PRIMARY KEY (payment_id, refund_id);

      ALTER TABLE order_items ADD COLUMN returned_quantity integer NOT NULL DEFAULT 0
        CHECK (returned_quantity BETWEEN 0 AND quantity);
      ALTER TABLE orders
        ADD COLUMN returned_minor_units bigint NOT NULL DEFAULT 0 CHECK (returned_minor_units BETWEEN 0 AND total_minor_units),
        DROP CONSTRAINT orders_paid_amount_check,
        ADD CONSTRAINT orders_paid_amount_check CHECK (
          CASE status
            WHEN 'pending_payment' THEN paid_minor_units BETWEEN 0 AND total_minor_units - returned_minor_units
              AND (paid_minor_units = 0 OR paid_minor_units < total_minor_units - returned_minor_units)
            WHEN 'cancelled' THEN paid_minor_units = 0
            ELSE paid_minor_units = total_minor_units - returned_minor_units
          END
        );
      CREATE TABLE order_returns (
        id uuid PRIMARY KEY,
        order_id uuid NOT NULL REFERENCES orders(id),
        amount_minor_units bigint NOT NULL CHECK (amount_minor_units BETWEEN 0 AND 9007199254740991),
        items jsonb NOT NULL,
        reason text NOT NULL,
        created_at timestamptz NOT NULL
      );
    `,
  },
];

export async function migrate(pool: Pool, schema = 'shop_orders'): Promise<void> {
  validateSchema(schema);
  await inTransaction(pool, async client => {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`shop-orders:migrate:${schema}`]);
    await client.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
    await client.query(`SET LOCAL search_path TO "${schema}"`);
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (version integer PRIMARY KEY)');
    const applied = await client.query<{ version: number }>('SELECT version FROM schema_migrations');
    const versions = new Set(applied.rows.map(row => row.version));
    for (const { version, sql } of migrations) {
      if (versions.has(version)) continue;
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [version]);
    }
  });
}
