import { AsyncLocalStorage } from 'node:async_hooks';
import type { Pool, PoolClient, QueryResultRow } from 'pg';
import type { TransactionManager } from '../../shared/application/ports';

/** Минимальный интерфейс выполнения SQL, который получают репозитории. */
export interface SqlExecutor {
  query<R extends QueryResultRow>(text: string, params?: readonly unknown[]): Promise<R[]>;
}

interface TransactionContext {
  readonly client: PoolClient;
  readonly afterCommit: Array<() => Promise<void>>;
}

/**
 * Адаптер PostgreSQL: пул соединений + менеджер транзакций.
 * Текущее соединение транзакции хранится в AsyncLocalStorage, поэтому
 * репозитории разных контекстов автоматически участвуют в одной транзакции,
 * а use cases ничего не знают о соединениях.
 */
export class PgDatabase implements SqlExecutor, TransactionManager {
  private readonly current = new AsyncLocalStorage<TransactionContext>();

  constructor(private readonly pool: Pool) {}

  async query<R extends QueryResultRow>(text: string, params: readonly unknown[] = []): Promise<R[]> {
    const context = this.current.getStore();
    const values = [...params];
    const result = context ? await context.client.query<R>(text, values) : await this.pool.query<R>(text, values);
    return result.rows;
  }

  async runInTransaction<T>(work: () => Promise<T>): Promise<T> {
    if (this.current.getStore()) {
      return work();
    }
    const client = await this.pool.connect();
    const context: TransactionContext = { client, afterCommit: [] };
    let result: T;
    try {
      await client.query('BEGIN');
      result = await this.current.run(context, work);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
    // Здесь мы уже вне AsyncLocalStorage: действия не увидят освобождённое соединение.
    for (const action of context.afterCommit) {
      this.runSafely(action);
    }
    return result;
  }

  afterCommit(action: () => Promise<void>): void {
    const context = this.current.getStore();
    if (context) {
      context.afterCommit.push(action);
    } else {
      this.runSafely(action);
    }
  }

  private runSafely(action: () => Promise<void>): void {
    action().catch((error: unknown) => {
      console.error('After-commit action failed', error);
    });
  }
}
