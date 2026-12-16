import { AsyncLocalStorage } from 'node:async_hooks';
import { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';
import { TransactionManager } from '../../kernel/ports';

/**
 * Тонкая обёртка над пулом соединений pg. Реализует порт TransactionManager:
 * внутри run() все вызовы query() идут через одно соединение (AsyncLocalStorage),
 * поэтому репозитории разных контекстов участвуют в одной транзакции,
 * не зная о ней и не передавая клиента друг другу.
 */
export class PgDatabase implements TransactionManager {
  private readonly storage = new AsyncLocalStorage<PoolClient>();

  constructor(private readonly pool: Pool) {}

  query<R extends QueryResultRow = QueryResultRow>(sql: string, params: unknown[] = []): Promise<QueryResult<R>> {
    const target = (this.storage.getStore() ?? this.pool) as Pool;
    return target.query<R>(sql, params);
  }

  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.storage.getStore()) return work();

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await this.storage.run(client, work);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // исходная ошибка важнее ошибки отката
      }
      throw error;
    } finally {
      client.release();
    }
  }

  close(): Promise<void> {
    return this.pool.end();
  }
}

/** Нарушение уникального ограничения PostgreSQL. */
export function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: string }).code === '23505';
}
