/**
 * Создание (или обновление) администратора.
 * Использование: npm run seed -- <email> <пароль> [имя]
 * Пример:        npm run seed -- admin@example.com admin12345 "Администратор"
 */
import { pool } from '../db/pool';
import { initDb } from '../db/initDb';
import { hashPassword } from '../lib/password';

async function main(): Promise<void> {
  const [email, password, name] = process.argv.slice(2);
  if (!email || !password) {
    console.error('Использование: npm run seed -- <email> <пароль> [имя]');
    process.exit(1);
  }
  if (password.length < 8) {
    console.error('Пароль должен содержать минимум 8 символов');
    process.exit(1);
  }

  await initDb();
  const passwordHash = await hashPassword(password);
  await pool.query(
    `INSERT INTO users (email, password_hash, name, role)
     VALUES ($1, $2, $3, 'admin')
     ON CONFLICT (email) DO UPDATE
       SET password_hash = EXCLUDED.password_hash,
           name = EXCLUDED.name,
           role = 'admin'`,
    [email.trim().toLowerCase(), passwordHash, name ?? 'Administrator'],
  );
  console.log(`Администратор ${email.trim().toLowerCase()} создан/обновлён`);
  await pool.end();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
