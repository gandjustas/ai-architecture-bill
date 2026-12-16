import 'dotenv/config';
import { hashPassword } from '../auth';
import { pool } from '../db';

/**
 * Creates an administrator or promotes an existing user (resetting the password).
 * Usage: npm run create-admin -- <email> <password>
 *    or: ADMIN_EMAIL=... ADMIN_PASSWORD=... npm run create-admin
 */
async function main() {
  const email = (process.argv[2] ?? process.env.ADMIN_EMAIL ?? '').trim().toLowerCase();
  const password = process.argv[3] ?? process.env.ADMIN_PASSWORD ?? '';

  if (!email || !email.includes('@')) throw new Error('Admin email is required');
  if (password.length < 8 || Buffer.byteLength(password, 'utf8') > 72) {
    throw new Error('Admin password must be 8+ characters and at most 72 bytes');
  }

  const passwordHash = await hashPassword(password);
  const { rows } = await pool.query<{ id: number }>(
    `INSERT INTO users (email, password_hash, role)
     VALUES ($1, $2, 'admin')
     ON CONFLICT (email) DO UPDATE SET role = 'admin', password_hash = EXCLUDED.password_hash
     RETURNING id`,
    [email, passwordHash],
  );
  console.log(`Admin ${email} ready (id=${rows[0].id})`);
}

main()
  .catch((err) => {
    console.error('Failed to create admin:', (err as Error).message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
