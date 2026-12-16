import { composeUsers } from './composition';
import { requiredEnv } from './config';
import { database, migrate } from './infrastructure/database';

async function main(): Promise<void> {
  const email = requiredEnv('ADMIN_EMAIL');
  const password = requiredEnv('ADMIN_PASSWORD');
  const pool = database(requiredEnv('DATABASE_URL'));
  try {
    await migrate(pool);
    const user = await composeUsers(pool).createAdmin(email, password);
    console.log(`Administrator created: ${user.email}`);
  } finally {
    await pool.end();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
