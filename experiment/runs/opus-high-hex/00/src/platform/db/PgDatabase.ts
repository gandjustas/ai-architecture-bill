import { AsyncLocalStorage } from 'node:async_hooks';
import type { Pool, PoolClient, QueryResultRow } from 'pg';
import type { TransactionManager } from '../../shared/application/ports';

/** Минимальный интерфейс выполнения SQL, который получают репозитории. */
export interface SqlExecutor {
  query<R extends QueryResultRow>(text: string, params?: readonly unknown[]): Promise<R[]>;
}

/**
 * Адаптер PostgreSQL: пул соединений + менеджер транзакций.
 * Текущее соединение транзакции хранится в AsyncLocalStorage, поэтому
 * репозитории разных контекстов автоматически участвуют в одной транзакции,
 * а use cases ничего не знают о соединениях.
 */
export class PgDatabase implements SqlExecutor, TransactionManager {
  private readonly current = new AsyncLocalStorage<PoolClient>();

  constructor(private readonly pool: Pool) {}

  async query<R extends QueryResultRow>(text: string, params: readonly unknown[] = []): Promise<R[]> {
    const client = this.current.getStore();
    const values = [...params];
    const result = client ? await client.query<R>(text, values) : await this.pool.query<R>(text, values);
    return result.rows;
  }

  async runInTransaction<T>(work: () => Promise<T>): Promise<T> {
    if (this.current.getStore()) {
      return work();
    }
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await this.current.run(client, work);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
}
