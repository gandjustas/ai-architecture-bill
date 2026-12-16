import type { Pool, PoolClient } from 'pg';
import type { Scope, UnitOfWork } from './orders/ports';

export class PgTransaction implements UnitOfWork {
  constructor(private pool: Pool, private scope: (client: PoolClient) => Scope) {}
  async run<T>(work: (scope: Scope) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let discard = false;
    try {
      await client.query('BEGIN');
      const value = await work(this.scope(client));
      await client.query('COMMIT');
      return value;
    } catch (error) {
      try { await client.query('ROLLBACK'); }
      catch { discard = true; }
      throw error;
    } finally {
      client.release(discard);
    }
  }
}
