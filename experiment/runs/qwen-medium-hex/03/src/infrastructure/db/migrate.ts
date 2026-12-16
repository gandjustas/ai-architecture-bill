import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Pool } from 'pg';

export async function migrate(pool: Pool): Promise<void> {
  const schema = readFileSync(join(__dirname, 'schema.sql'), 'utf8');
  await pool.query(schema);
}

if (require.main === module) {
  try {
    process.loadEnvFile();
  } catch {
    // .env is optional
  }
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    console.error('DATABASE_URL is required');
    process.exit(1);
  }
  const pool = new Pool({ connectionString });
  migrate(pool)
    .then(() => {
      console.log('Schema applied');
      return pool.end();
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
