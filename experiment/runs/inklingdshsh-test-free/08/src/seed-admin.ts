import bcrypt from 'bcryptjs';
import { pool } from './db.js';
import { migrate } from './schema.js';

/**
 * Создаёт персонал (admin/manager/support — роль задаётся SEED_ROLE, по умолчанию admin)
 * из переменных окружения:
 *   ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_NAME, SEED_ROLE
 */
async function main() {
  const email = (process.env.ADMIN_EMAIL ?? 'admin@example.com').trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD;
  const name = process.env.ADMIN_NAME?.trim() || null;
  const role = (process.env.SEED_ROLE ?? 'admin').trim().toLowerCase();
  if (!['admin', 'manager', 'support'].includes(role)) {
    console.error('Неподдерживаемая SEED_ROLE: ' + role + ' (ожидаются admin, manager, support)');
    process.exit(1);
  }
  if (!password || password.length < 8) {
    console.error('Укажите ADMIN_PASSWORD (минимум 8 символов)');
    process.exit(1);
  }

  await migrate();
  const hash = await bcrypt.hash(password, 10);
  const result = await pool.query(
    `INSERT INTO users (email, password_hash, name, role)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash, role = EXCLUDED.role
     RETURNING id, email, role`,
    [email, hash, name, role],
  );
  console.log(`Персонал готов: ${result.rows[0].email} (${result.rows[0].role}, id=${result.rows[0].id})`);
  await pool.end();
}

main().catch(async (err) => {
  console.error('Ошибка:', err);
  await pool.end();
  process.exit(1);
});
