import { AsyncLocalStorage } from 'node:async_hooks';
import { Pool, PoolClient, QueryResultRow } from 'pg';
import { TransactionManager } from '../../domain/ports';

/**
 * Обёртка над пулом. Если код выполняется внутри `run`, все запросы
 * идут через один клиент в одной транзакции (контекст хранится в AsyncLocalStorage).
 */
export class Database implements TransactionManager {
  private readonly als = new AsyncLocalStorage<PoolClient>();

  constructor(private readonly pool: Pool) {}

  async query<R extends QueryResultRow = any>(sql: string, params: unknown[] = []): Promise<R[]> {
    const client = this.als.getStore();
    const result = client ? await client.query<R>(sql, params) : await this.pool.query<R>(sql, params);
    return result.rows;
  }

  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.als.getStore()) return work(); // вложенный вызов — та же транзакция
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await this.als.run(client, work);
      await client.query('COMMIT');
      return result;
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> { await this.pool.end(); }
}
