import { readFile } from 'node:fs/promises';
import type { Pool, PoolClient } from 'pg';

export async function initializeDatabase(pool: Pool) {
  const schema = await readFile(new URL('../schema.sql', import.meta.url), 'utf8');
  await transaction(pool, async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(68492713)');
    await db.query(schema);
  });
}

export async function transaction<T>(pool: Pool, work: (db: PoolClient) => Promise<T>) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const result = await work(db);
    await db.query('COMMIT');
    return result;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
}
