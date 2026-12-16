import dotenv from 'dotenv';
import { pool, initDb } from './db';
import { hashPassword } from './auth';

dotenv.config();

async function ensureUser(email: string, password: string, role: string, region: string) {
  const r = await pool.query('SELECT id FROM users WHERE email=$1', [email]);
  if (r.rowCount) {
    console.log(`${role} already exists:`, email);
  } else {
    await pool.query('INSERT INTO users(email, password_hash, role, region) VALUES ($1,$2,$3,$4)', [email, hashPassword(password), role, region]);
    console.log(`${role} created:`, email, 'region:', region);
  }
}

async function main() {
  await initDb();
  await ensureUser(process.env.ADMIN_EMAIL || 'admin@example.com', process.env.ADMIN_PASSWORD || 'admin', 'admin', process.env.ADMIN_REGION || 'Москва');
  await ensureUser(process.env.MANAGER_EMAIL || 'manager@example.com', process.env.MANAGER_PASSWORD || 'manager', 'manager', process.env.MANAGER_REGION || 'Москва');
  await ensureUser(process.env.SUPPORT_EMAIL || 'support@example.com', process.env.SUPPORT_PASSWORD || 'support', 'support', process.env.SUPPORT_REGION || 'Москва');
  await pool.end();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
