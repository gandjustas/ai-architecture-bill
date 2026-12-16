import { createApp } from './app';
import { config } from './config';
import { pool } from './db';
import { migrate } from './migrate';
import { ensureAdmin } from './routes/auth';

async function main() {
  const applied = await migrate();
  if (applied.length) console.log(`Применены миграции: ${applied.join(', ')}`);

  if (config.adminEmail && config.adminPassword) {
    await ensureAdmin(config.adminEmail, config.adminPassword, config.adminRegion);
  }

  const server = createApp().listen(config.port, () => {
    console.log(`Сервис запущен на порту ${config.port}`);
  });

  const shutdown = () => {
    server.close(() => {
      pool.end().finally(() => process.exit(0));
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('Не удалось запустить сервис:', err);
  process.exit(1);
});
