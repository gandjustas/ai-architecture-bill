import { AsyncLocalStorage } from 'node:async_hooks';
import { Pool, PoolClient, QueryResultRow } from 'pg';
import { TransactionManager } from '../application/ports';

/**
 * Thin wrapper over pg Pool. Queries automatically join the transaction
 * started by PgTransactionManager in the current async context.
 */
export class Database {
  private readonly storage = new AsyncLocalStorage<PoolClient>();

  constructor(readonly pool: Pool) {}

  static connect(connectionString: string): Database {
    return new Database(new Pool({ connectionString }));
  }

  query<R extends QueryResultRow = any>(text: string, params: unknown[] = []) {
    const client = this.storage.getStore();
    return (client ?? this.pool).query<R>(text, params);
  }

  async transaction<T>(work: () => Promise<T>): Promise<T> {
    if (this.storage.getStore()) return work();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await this.storage.run(client, work);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  close(): Promise<void> {
    return this.pool.end();
  }
}

export class PgTransactionManager implements TransactionManager {
  constructor(private readonly db: Database) {}
  run<T>(work: () => Promise<T>): Promise<T> {
    return this.db.transaction(work);
  }
}
