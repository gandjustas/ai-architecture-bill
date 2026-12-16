import { AsyncLocalStorage } from 'node:async_hooks';
import { Pool, type PoolClient, type QueryResultRow } from 'pg';

/**
 * Обёртка над пулом pg. Текущая транзакция хранится в AsyncLocalStorage,
 * поэтому репозитории разных контекстов, вызванные внутри одного
 * TransactionManager.run, автоматически работают в одной транзакции.
 */
export class Database {
  private readonly txStorage = new AsyncLocalStorage<PoolClient>();
  readonly pool: Pool;

  constructor(connectionString: string) {
    this.pool = new Pool({ connectionString, max: 10 });
  }

  async query<R extends QueryResultRow = QueryResultRow>(sql: string, params: unknown[] = []): Promise<R[]> {
    const executor = this.txStorage.getStore() ?? this.pool;
    const result = await executor.query<R>(sql, params);
    return result.rows;
  }

  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    if (this.txStorage.getStore()) {
      return fn();
    }
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await this.txStorage.run(client, fn);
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

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Невалидный uuid не может совпасть ни с одной записью — не отправляем его в БД. */
export function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}

export function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: string }).code === '23505';
}
