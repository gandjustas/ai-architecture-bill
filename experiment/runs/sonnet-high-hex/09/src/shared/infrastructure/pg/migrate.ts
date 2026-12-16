import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Pool } from 'pg';

async function main(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL is required');

  const sql = readFileSync(join(__dirname, '..', '..', '..', '..', 'db', 'schema.sql'), 'utf8');
  const pool = new Pool({ connectionString });
  try {
    await pool.query(sql);
    console.log('Schema applied');
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
