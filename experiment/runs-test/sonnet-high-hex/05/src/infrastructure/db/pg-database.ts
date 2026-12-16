import { AsyncLocalStorage } from 'node:async_hooks';
import { Pool, PoolClient, QueryResult, QueryResultRow, types } from 'pg';
import { TransactionManager } from '../../shared/kernel/ports';

// BIGINT (oid 20) is used for money in kopecks; values stay far below 2^53.
types.setTypeParser(20, (value) => Number(value));

/**
 * Thin wrapper over pg.Pool. Inside `run` every query automatically goes through
 * the transaction's connection, so repositories do not need to know about it.
 */
export class PgDatabase implements TransactionManager {
  private readonly storage = new AsyncLocalStorage<PoolClient>();

  constructor(readonly pool: Pool) {}

  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    params: unknown[] = [],
  ): Promise<QueryResult<R>> {
    const client = this.storage.getStore();
    return client ? client.query<R>(text, params) : this.pool.query<R>(text, params);
  }

  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.storage.getStore()) {
      return work(); // join the surrounding transaction
    }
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
        // connection is broken; the original error is more useful
      }
      throw error;
    } finally {
      client.release();
    }
  }
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Guards uuid-typed columns against malformed ids coming from URLs. */
export function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}

export function isUniqueViolation(error: unknown, constraint?: string): boolean {
  const e = error as { code?: string; constraint?: string } | null;
  return !!e && e.code === '23505' && (constraint === undefined || e.constraint === constraint);
}
