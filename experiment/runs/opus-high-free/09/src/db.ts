import { Pool, PoolClient, types } from 'pg';
import { config } from './config';

// BIGINT (money in minor units, ids, counts) comes back from pg as a string by default.
// All our values fit into a JS safe integer; refuse silently losing precision.
types.setTypeParser(types.builtins.INT8, (value: string) => {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) {
    throw new Error(`BIGINT value ${value} exceeds Number.MAX_SAFE_INTEGER`);
  }
  return n;
});

export const pool = new Pool({ connectionString: config.databaseUrl });

export type Queryable = Pool | PoolClient;

export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === '23505';
}
