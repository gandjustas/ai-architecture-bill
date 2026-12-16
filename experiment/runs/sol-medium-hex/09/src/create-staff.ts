import { randomUUID } from 'node:crypto';
import { RegisterUser } from './contexts/users/application/use-cases.js';
import { passwords } from './contexts/users/infrastructure/crypto.js';
import { PostgresUsers } from './contexts/users/infrastructure/postgres.js';
import { openPool } from './infrastructure/postgres.js';

async function createStaff(): Promise<void> {
  const [role, email, region] = process.argv.slice(2);
  if (role !== 'admin' && role !== 'manager' && role !== 'support') {
    throw new Error('Staff role must be admin, manager or support');
  }
  const password = process.env.STAFF_PASSWORD ?? (role === 'admin' ? process.env.ADMIN_PASSWORD : undefined);
  if (!email || !region || !password) {
    throw new Error('Pass the staff email and region as arguments and set STAFF_PASSWORD');
  }
  const pool = openPool();
  try {
    const register = new RegisterUser(new PostgresUsers(pool), passwords, randomUUID);
    const user = await register.execute(email, password, region, role);
    console.log(`Staff user created: ${user.email} (${user.role})`);
  } finally {
    await pool.end();
  }
}

try {
  await createStaff();
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Failed to create staff user');
  process.exitCode = 1;
}
