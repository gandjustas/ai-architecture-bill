import { composeUsers } from './composition';
import { requiredEnv } from './config';
import { database, migrate } from './infrastructure/database';

async function main(): Promise<void> {
  const role = process.argv[2];
  if (role !== 'admin' && role !== 'manager' && role !== 'support') {
    throw new Error('Specify a staff role: admin, manager or support');
  }
  const prefix = role === 'admin' ? 'ADMIN' : 'STAFF';
  const email = requiredEnv(`${prefix}_EMAIL`);
  const password = requiredEnv(`${prefix}_PASSWORD`);
  const region = requiredEnv(`${prefix}_REGION`);
  const pool = database(requiredEnv('DATABASE_URL'));
  try {
    await migrate(pool);
    const user = await composeUsers(pool).createStaff(role, email, password, region);
    console.log(`Created ${user.role} account: ${user.email}`);
  } finally {
    await pool.end();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
