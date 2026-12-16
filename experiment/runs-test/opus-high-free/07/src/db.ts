import { Pool, PoolClient, types } from 'pg';

// BIGINT (int8) columns hold money in minor units and ids; inputs are validated as safe integers,
// so converting to Number is lossless.
types.setTypeParser(types.builtins.INT8, (v) => Number(v));

export function createPool(connectionString: string): Pool {
  return new Pool({ connectionString, max: 10 });
}

export async function withTransaction<T>(pool: Pool, fn: (client: PoolClient) => Promise<T>): Promise<T> {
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
