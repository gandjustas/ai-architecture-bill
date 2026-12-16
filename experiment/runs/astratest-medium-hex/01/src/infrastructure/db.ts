import { Pool, PoolClient } from 'pg'

export async function transaction<T>(pool: Pool, action: (db: PoolClient) => Promise<T>) {
  const db = await pool.connect()
  try {
    await db.query('BEGIN')
    const result = await action(db)
    await db.query('COMMIT')
    return result
  } catch (error) {
    await db.query('ROLLBACK')
    throw error
  } finally { db.release() }
}

export async function initialize(pool: Pool) {
  await transaction(pool, async db => {
    await db.query('SELECT pg_advisory_xact_lock(194236, 1)')
    await db.query(`
      CREATE TABLE IF NOT EXISTS users (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text UNIQUE NOT NULL,
        password_hash text NOT NULL, role text NOT NULL DEFAULT 'buyer' CHECK(role IN ('buyer','admin'))
      );
      CREATE TABLE IF NOT EXISTS sessions (
        digest text PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id), expires_at timestamptz NOT NULL
      );
      CREATE TABLE IF NOT EXISTS products (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL,
        price_kopecks integer NOT NULL CHECK(price_kopecks >= 0), stock integer NOT NULL CHECK(stock >= 0)
      );
      CREATE TABLE IF NOT EXISTS cart_items (
        user_id uuid NOT NULL REFERENCES users(id), product_id uuid NOT NULL REFERENCES products(id),
        quantity integer NOT NULL CHECK(quantity > 0), PRIMARY KEY(user_id, product_id)
      );
      CREATE TABLE IF NOT EXISTS orders (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users(id),
        status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','paid','cancelled')),
        items jsonb NOT NULL, total_kopecks bigint NOT NULL CHECK(total_kopecks BETWEEN 0 AND 9007199254740991),
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS orders_user_idx ON orders(user_id);
    `)
  })
}
