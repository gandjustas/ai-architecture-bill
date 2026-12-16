/**
 * Создание (или обновление) пользователя-сотрудника: администратора, менеджера
 * или оператора поддержки. Покупатели регистрируются сами (POST /api/auth/register).
 * Использование: npm run seed -- <email> <пароль> [имя] [роль]
 * Примеры:
 *   npm run seed -- admin@example.com admin12345 "Администратор"
 *   npm run seed -- manager@example.com manager12345 "Менеджер" manager
 *   npm run seed -- support@example.com support12345 "Поддержка" support
 */
import { pool } from '../db/pool';
import { initDb } from '../db/initDb';
import { hashPassword } from '../lib/password';

const SEEDABLE_ROLES = ['manager', 'support', 'admin'] as const;

async function main(): Promise<void> {
  const [email, password, name, roleArg] = process.argv.slice(2);
  if (!email || !password) {
    console.error(
      'Использование: npm run seed -- <email> <пароль> [имя] [роль]\n' +
        `Роль — одна из: ${SEEDABLE_ROLES.join(', ')} (по умолчанию admin)`,
    );
    process.exit(1);
  }
  const role = roleArg ?? 'admin';
  if (!(SEEDABLE_ROLES as readonly string[]).includes(role)) {
    console.error(`Роль должна быть одной из: ${SEEDABLE_ROLES.join(', ')}`);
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
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (email) DO UPDATE
       SET password_hash = EXCLUDED.password_hash,
           name = EXCLUDED.name,
           role = EXCLUDED.role`,
    [email.trim().toLowerCase(), passwordHash, name ?? 'Staff', role],
  );
  console.log(`Пользователь ${email.trim().toLowerCase()} создан/обновлён с ролью "${role}"`);
  await pool.end();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
