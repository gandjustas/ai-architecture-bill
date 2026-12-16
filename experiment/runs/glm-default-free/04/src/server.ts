import { app } from './app';
import { config } from './config';
import { initDb } from './db/initDb';
import { pool } from './db/pool';

async function main(): Promise<void> {
  if ((process.env.INIT_DB ?? 'true') === 'true') {
    await initDb();
    console.log('Схема БД проверена/создана (db/schema.sql)');
  }

  const server = app.listen(config.port, () => {
    console.log(`API сервиса заказов слушает http://localhost:${config.port}`);
  });

  const shutdown = async (): Promise<void> => {
    server.close();
    await pool.end();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((error) => {
  console.error('Не удалось запустить сервер:', error);
  process.exit(1);
});
