import { AsyncLocalStorage } from 'node:async_hooks';
import { Pool, PoolClient, QueryResultRow } from 'pg';
import { TransactionRunner } from '../application/ports';

/**
 * Обёртка над пулом PostgreSQL. Текущая транзакция хранится в AsyncLocalStorage,
 * поэтому репозитории разных контекстов автоматически работают в одной транзакции,
 * если use case открыл её через TransactionRunner.
 */
export class Database {
  private readonly current = new AsyncLocalStorage<PoolClient>();

  constructor(private readonly pool: Pool) {}

  async query<R extends QueryResultRow = QueryResultRow>(text: string, params: unknown[] = []): Promise<R[]> {
    const client = this.current.getStore();
    const result = client ? await client.query<R>(text, params) : await this.pool.query<R>(text, params);
    return result.rows;
  }

  async transaction<T>(work: () => Promise<T>): Promise<T> {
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

  async close(): Promise<void> {
    await this.pool.end();
  }
}

export class PgTransactionRunner implements TransactionRunner {
  constructor(private readonly db: Database) {}

  run<T>(work: () => Promise<T>): Promise<T> {
    return this.db.transaction(work);
  }
}

export function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: string }).code === '23505';
}
