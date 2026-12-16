import bcrypt from 'bcryptjs';
import { createApp } from './app';
import { config } from './config';
import { pool } from './db';
import { runMigrations } from './migrate';
import { startNotificationWorker } from './notifications';

/** Создаёт администратора из переменных окружения, если такого пользователя ещё нет. */
async function ensureAdmin(): Promise<void> {
  if (!config.adminEmail || !config.adminPassword) return;
  const email = config.adminEmail.trim().toLowerCase();
  const hash = await bcrypt.hash(config.adminPassword, 10);
  const result = await pool.query(
    `INSERT INTO users (email, password_hash, role) VALUES ($1, $2, 'admin')
     ON CONFLICT (email) DO NOTHING`,
    [email, hash],
  );
  if (result.rowCount) console.log(`Admin user ${email} created`);
}

async function main() {
  await runMigrations();
  await ensureAdmin();
  const app = createApp();
  const server = app.listen(config.port, () => {
    console.log(`Shop orders service listening on port ${config.port}`);
  });

  const stopNotificationWorker = startNotificationWorker();

  const shutdown = () => {
    stopNotificationWorker();
    server.close(() => {
      pool.end().finally(() => process.exit(0));
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
