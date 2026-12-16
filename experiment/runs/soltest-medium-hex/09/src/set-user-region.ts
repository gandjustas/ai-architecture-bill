import { composeUsers } from './composition';
import { requiredEnv } from './config';
import { database, migrate } from './infrastructure/database';

async function main(): Promise<void> {
  const email = requiredEnv('ACCOUNT_EMAIL');
  const region = requiredEnv('ACCOUNT_REGION');
  const pool = database(requiredEnv('DATABASE_URL'));
  try {
    await migrate(pool);
    await composeUsers(pool).assignRegion(email, region);
    console.log(`Updated region for ${email}`);
  } finally {
    await pool.end();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
