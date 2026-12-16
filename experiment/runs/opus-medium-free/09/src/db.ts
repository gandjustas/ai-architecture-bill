import { Pool, PoolClient, types } from 'pg';
import { config } from './config';

// BIGINT (int8) по умолчанию приходит строкой. Суммы в копейках и id
// укладываются в Number.MAX_SAFE_INTEGER, поэтому парсим в number.
types.setTypeParser(20, (value: string) => {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) {
    throw new Error(`BIGINT value ${value} exceeds safe integer range`);
  }
  return n;
});

export const pool = new Pool({ connectionString: config.databaseUrl });

/**
 * Выполняет функцию в транзакции. При ошибке делает ROLLBACK.
 */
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
