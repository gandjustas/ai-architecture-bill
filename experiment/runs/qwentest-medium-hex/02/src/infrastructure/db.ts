import { AsyncLocalStorage } from 'node:async_hooks';
import { Pool, PoolClient, QueryResultRow } from 'pg';
import { Transactor } from '../shared/transaction';

export class Database implements Transactor {
  private readonly als = new AsyncLocalStorage<PoolClient>();

  constructor(private readonly pool: Pool) {}

  query<T extends QueryResultRow = QueryResultRow>(text: string, params?: unknown[]) {
    const client: Pool | PoolClient = this.als.getStore() ?? this.pool;
    return client.query<T>(text, params);
  }

  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.als.getStore()) {
      return work();
    }
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await this.als.run(client, work);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

export function createPool(connectionString: string): Pool {
  return new Pool({ connectionString });
}
