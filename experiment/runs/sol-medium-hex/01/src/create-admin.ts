import { randomUUID } from 'node:crypto';
import { RegisterUser } from './contexts/users/application/use-cases.js';
import { passwords } from './contexts/users/infrastructure/crypto.js';
import { PostgresUsers } from './contexts/users/infrastructure/postgres.js';
import { openPool } from './infrastructure/postgres.js';

async function createAdmin(): Promise<void> {
  const email = process.argv[2];
  const password = process.env.ADMIN_PASSWORD;
  if (!email || !password) {
    throw new Error('Pass the administrator email as an argument and set ADMIN_PASSWORD');
  }
  const pool = openPool();
  try {
    const register = new RegisterUser(new PostgresUsers(pool), passwords, randomUUID);
    const user = await register.execute(email, password, 'admin');
    console.log(`Administrator created: ${user.email}`);
  } finally {
    await pool.end();
  }
}

try {
  await createAdmin();
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Failed to create administrator');
  process.exitCode = 1;
}
