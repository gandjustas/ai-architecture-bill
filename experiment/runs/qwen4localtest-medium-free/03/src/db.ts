import { Pool, PoolClient, types } from "pg";
import { config } from "./config";

// цены храним в копейках (BIGINT); для сервиса они всегда помещаются в number
types.setTypeParser(20, (value) => parseInt(value, 10));

export const pool = new Pool({ connectionString: config.databaseUrl });

export async function query<T = any>(text: string, params: any[] = []): Promise<{ rows: T[]; rowCount: number }> {
  const result = await pool.query(text, params);
  return { rows: result.rows as unknown as T[], rowCount: result.rowCount ?? 0 };
}

export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
}