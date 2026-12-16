import bcrypt from 'bcryptjs';
import { pool } from './db.js';
import { migrate } from './schema.js';

/**
 * Создаёт администратора (или обновляет пароль) из переменных окружения:
 *   ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_NAME
 */
async function main() {
  const email = (process.env.ADMIN_EMAIL ?? 'admin@example.com').trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD;
  const name = process.env.ADMIN_NAME?.trim() || null;
  if (!password || password.length < 8) {
    console.error('Укажите ADMIN_PASSWORD (минимум 8 символов)');
    process.exit(1);
  }

  await migrate();
  const hash = await bcrypt.hash(password, 10);
  const result = await pool.query(
    `INSERT INTO users (email, password_hash, name, role)
     VALUES ($1, $2, $3, 'admin')
     ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash, role = 'admin'
     RETURNING id, email, role`,
    [email, hash, name],
  );
  console.log(`Администратор готов: ${result.rows[0].email} (id=${result.rows[0].id})`);
  await pool.end();
}

main().catch(async (err) => {
  console.error('Ошибка:', err);
  await pool.end();
  process.exit(1);
});
