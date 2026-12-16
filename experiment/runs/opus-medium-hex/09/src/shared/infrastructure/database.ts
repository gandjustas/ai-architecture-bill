import { AsyncLocalStorage } from 'node:async_hooks';
import { Pool, PoolClient, QueryResultRow } from 'pg';
import { TransactionRunner } from '../application/ports';

interface TransactionContext {
  client: PoolClient;
  afterCommit: (() => Promise<void>)[];
}

/**
 * Обёртка над пулом PostgreSQL. Текущая транзакция хранится в AsyncLocalStorage,
 * поэтому репозитории разных контекстов автоматически работают в одной транзакции,
 * если use case открыл её через TransactionRunner.
 */
export class Database {
  private readonly current = new AsyncLocalStorage<TransactionContext>();

  constructor(private readonly pool: Pool) {}

  async query<R extends QueryResultRow = QueryResultRow>(text: string, params: unknown[] = []): Promise<R[]> {
    const tx = this.current.getStore();
    const result = tx ? await tx.client.query<R>(text, params) : await this.pool.query<R>(text, params);
    return result.rows;
  }

  async transaction<T>(work: () => Promise<T>): Promise<T> {
    if (this.current.getStore()) {
      return work();
    }
    const client = await this.pool.connect();
    const context: TransactionContext = { client, afterCommit: [] };
    let result!: T;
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
    await runAll(context.afterCommit);
    return result;
  }

  /** Отложить действие до фиксации текущей транзакции (или выполнить сразу). */
  async afterCommit(action: () => Promise<void>): Promise<void> {
    const tx = this.current.getStore();
    if (tx) {
      tx.afterCommit.push(action);
    } else {
      await runAll([action]);
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

async function runAll(actions: (() => Promise<void>)[]): Promise<void> {
  for (const action of actions) {
    try {
      await action();
    } catch (error) {
      // Данные уже зафиксированы; сбой побочного действия только логируем.
      console.error('Ошибка действия после фиксации транзакции', error);
    }
  }
}

export class PgTransactionRunner implements TransactionRunner {
  constructor(private readonly db: Database) {}

  run<T>(work: () => Promise<T>): Promise<T> {
    return this.db.transaction(work);
  }

  afterCommit(action: () => Promise<void>): Promise<void> {
    return this.db.afterCommit(action);
  }
}

export function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: string }).code === '23505';
}
