import { Pool } from 'pg';

/**
 * Infrastructure: пул соединений PostgreSQL.
 * Создаётся лениво, один на процесс.
 */

let pool: Pool | null = null;

export function getPool(): Pool {
  if (!pool) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error('Не задана переменная окружения DATABASE_URL');
    }
    pool = new Pool({ connectionString, max: 10 });
  }
  return pool;
}

export async function closePool(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
  }
}
