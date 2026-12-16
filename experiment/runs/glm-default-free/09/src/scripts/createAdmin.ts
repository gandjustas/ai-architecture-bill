/**
 * Создание (или обновление) сотрудника.
 * Использование: npm run seed -- <email> <пароль> <роль> <регион> [имя]
 * Примеры:
 *   npm run seed -- admin@example.com admin12345 admin moscow
 *   npm run seed -- manager-msk@example.com manager12345 manager moscow "Менеджер Москва"
 *   npm run seed -- support-spb@example.com support12345 support spb "Поддержка СПб"
 * Роли: manager, support, admin. Регионы: moscow, spb, regions.
 */
import { pool } from '../db/pool';
import { initDb } from '../db/initDb';
import { hashPassword } from '../lib/password';
import { isRegion } from '../lib/regions';

const SEEDABLE_ROLES = ['manager', 'support', 'admin'] as const;

async function main(): Promise<void> {
  const [email, password, roleArg, regionArg, name] = process.argv.slice(2);
  if (!email || !password || !roleArg || !regionArg) {
    console.error(
      'Использование: npm run seed -- <email> <пароль> <роль> <регион> [имя]\n' +
        `Роли: ${SEEDABLE_ROLES.join(', ')}; регионы: moscow, spb, regions`,
    );
    process.exit(1);
  }
  const role = roleArg;
  if (!(SEEDABLE_ROLES as readonly string[]).includes(role)) {
    console.error(`Роль должна быть одной из: ${SEEDABLE_ROLES.join(', ')}`);
    process.exit(1);
  }
  if (!isRegion(regionArg)) {
    console.error('Регион должен быть одним из: moscow, spb, regions');
    process.exit(1);
  }
  if (password.length < 8) {
    console.error('Пароль должен содержать минимум 8 символов');
    process.exit(1);
  }

  await initDb();
  const passwordHash = await hashPassword(password);
  await pool.query(
    `INSERT INTO users (email, password_hash, name, role, region)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (email) DO UPDATE
       SET password_hash = EXCLUDED.password_hash,
           name = EXCLUDED.name,
           role = EXCLUDED.role,
           region = EXCLUDED.region`,
    [email.trim().toLowerCase(), passwordHash, name ?? 'Staff', role, regionArg],
  );
  console.log(
    `Пользователь ${email.trim().toLowerCase()} создан/обновлён: роль "${role}", регион "${regionArg}"`,
  );
  await pool.end();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
