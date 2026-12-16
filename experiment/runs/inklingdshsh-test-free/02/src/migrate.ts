import { migrate } from './schema.js';
import { pool } from './db.js';

migrate()
  .then(async () => {
    console.log('Миграции применены');
    await pool.end();
  })
  .catch(async (err) => {
    console.error('Ошибка миграций:', err);
    await pool.end();
    process.exit(1);
  });
