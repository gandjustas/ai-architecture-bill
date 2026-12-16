import { Pool, type PoolClient } from 'pg';

if (!process.env.DATABASE_URL) throw new Error('Задайте DATABASE_URL');
export const db = new Pool({ connectionString: process.env.DATABASE_URL });

db.on('error', error => console.error('Ошибка соединения с PostgreSQL', error.message));

export async function transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await db.connect();
  let broken = false;
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      broken = true;
    }
    throw error;
  } finally {
    client.release(broken);
  }
}
