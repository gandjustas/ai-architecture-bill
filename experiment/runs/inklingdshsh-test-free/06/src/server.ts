import { createApp } from './app.js';
import { config } from './config.js';
import { pool } from './db.js';

async function main() {
  const app = await createApp();
  const server = app.listen(config.port, () => {
    console.log(`Сервис запущен: http://127.0.0.1:${config.port}`);
  });

  const shutdown = async () => {
    server.close(async () => {
      await pool.end();
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('Ошибка запуска:', err);
  process.exit(1);
});
