import { Pool, PoolClient, types } from 'pg';
import { config } from './config';

// BIGINT (OID 20) по умолчанию приходит строкой. Суммы в копейках помещаются
// в безопасный диапазон Number (до ~9e15 копеек), поэтому приводим к числу.
types.setTypeParser(20, (value) => Number(value));

export const pool = new Pool({ connectionString: config.databaseUrl });

export type Queryable = Pick<Pool, 'query'> | Pick<PoolClient, 'query'>;

/** Выполняет fn в транзакции: COMMIT при успехе, ROLLBACK при любом исключении. */
export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // исходная ошибка важнее ошибки отката
    }
    throw err;
  } finally {
    client.release();
  }
}
