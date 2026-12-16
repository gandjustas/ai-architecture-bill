import { loadEnv } from './config';
import { createPool } from './db';
import { migrate } from './schema';

async function main(): Promise<void> {
  loadEnv();
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL environment variable is required');
  const pool = createPool(url);
  try {
    await migrate(pool);
    console.log('Migration complete');
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
