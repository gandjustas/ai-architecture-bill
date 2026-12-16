import { Pool, PoolClient, QueryResultRow } from 'pg';

const SCHEMA_NAME_PATTERN = /^[a-z_][a-z0-9_]*$/i;

/**
 * Thin infrastructure wrapper around the pg connection pool. Every PostgreSQL
 * adapter depends on this class; domain and application layers never see it.
 */
export class Database {
  private readonly pool: Pool;

  constructor(connectionString: string, private readonly schema: string) {
    if (!SCHEMA_NAME_PATTERN.test(schema)) {
      throw new Error(`invalid schema name: ${schema}`);
    }
    this.pool = new Pool({ connectionString });
    this.pool.on('error', (error: Error) => {
      console.error('unexpected PostgreSQL pool error:', error.message);
    });
    // Every new connection gets the correct search_path as its very first
    // queued statement, so all later queries resolve unqualified table names
    // inside the target schema.
    this.pool.on('connect', (client: PoolClient) => {
      client.query(`SET search_path TO ${this.schema}`).catch(() => undefined);
    });
  }

  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    params: readonly unknown[] = [],
  ): Promise<T[]> {
    return this.pool
      .query(text, params as unknown[])
      .then((result) => result.rows as T[]);
  }

  async execute(text: string, params: readonly unknown[] = []): Promise<number> {
    const result = await this.pool.query(text, params as unknown[]);
    return result.rowCount ?? 0;
  }

  async withTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      try {
        const result = await work(client);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    } finally {
      client.release();
    }
  }

  async ensureSchema(schemaSql: string): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query(`CREATE SCHEMA IF NOT EXISTS ${this.schema}`);
      await client.query(`SET search_path TO ${this.schema}`);
      await client.query(schemaSql);
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
