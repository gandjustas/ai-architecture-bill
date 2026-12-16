import dotenv from 'dotenv';
import { pool, initDb } from './db';
import { hashPassword } from './auth';

dotenv.config();

async function main() {
  await initDb();
  const email = process.env.ADMIN_EMAIL || 'admin@example.com';
  const password = process.env.ADMIN_PASSWORD || 'admin';
  const r = await pool.query('SELECT id FROM users WHERE email=$1', [email]);
  if (r.rowCount) {
    console.log('admin already exists:', email);
  } else {
    await pool.query('INSERT INTO users(email, password_hash, role) VALUES ($1,$2,$3)', [email, hashPassword(password), 'admin']);
    console.log('admin created:', email);
  }
  await pool.end();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
