import { Database } from '../shared/infrastructure/database';
import { SCHEMA_SQL } from '../shared/infrastructure/schema-sql';

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL environment variable is required');
  }
  const schema = process.env.DATABASE_SCHEMA ?? 'public';
  const db = new Database(databaseUrl, schema);
  try {
    await db.ensureSchema(SCHEMA_SQL);
    console.log(`schema "${schema}" applied`);
  } finally {
    await db.close();
  }
}

main().catch((error) => {
  console.error('migration failed:', error);
  process.exit(1);
});
