import { pool } from './index';
import { SCHEMA_SQL } from './schema';

/** Applies the database schema. Idempotent, safe to run on every start. */
export async function runMigrations(): Promise<void> {
  await pool.query(SCHEMA_SQL);
}

if (require.main === module) {
  runMigrations()
    .then(() => {
      console.log('Migrations applied');
      return pool.end();
    })
    .then(() => process.exit(0))
    .catch((error) => {
      console.error('Migration failed:', error);
      process.exit(1);
    });
}
