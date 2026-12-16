import { Pool, PoolClient } from 'pg';
import { Scope, Transactions } from '../orders/application';

export class PgTransactions implements Transactions {
  constructor(private pool: Pool, private scope: (client: PoolClient) => Scope) {}
  async run<T>(work: (scope: Scope) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let discard = false;
    try {
      await client.query('BEGIN');
      const result = await work(this.scope(client));
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch { discard = true; }
      throw error;
    } finally { client.release(discard); }
  }
}
