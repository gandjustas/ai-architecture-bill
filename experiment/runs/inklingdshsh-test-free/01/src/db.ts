import { Pool, QueryResultRow } from 'pg';
import { config } from './config.js';

export const pool = new Pool({ connectionString: config.databaseUrl });

export async function query<T extends QueryResultRow = QueryResultRow>(text: string, params?: any[]) {
  return pool.query<T>(text, params);
}
