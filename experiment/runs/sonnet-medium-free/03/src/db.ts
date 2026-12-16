import fs from "fs";
import path from "path";
import { Pool, PoolClient, types } from "pg";

// BIGINT (копейки, id) приходит строкой — приводим к number (значения заведомо < 2^53).
types.setTypeParser(20, (v) => parseInt(v, 10));

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL || "postgres://postgres:postgres@localhost:5432/shop",
});

export async function migrate(): Promise<void> {
  const sql = fs.readFileSync(path.join(__dirname, "..", "schema.sql"), "utf8");
  await pool.query(sql);
}

export async function withTransaction<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}
