import { readFileSync } from 'fs';
import { join } from 'path';
import { pool } from './pool';

/** Применяет db/schema.sql (идемпотентный) к базе. */
export async function initDb(): Promise<void> {
  const schemaPath = join(__dirname, '..', '..', 'db', 'schema.sql');
  const schema = readFileSync(schemaPath, 'utf-8');
  await pool.query(schema);
}
