import { migrate } from './migrate';
import { pool } from './db';

migrate()
  .then((applied) => {
    console.log(applied.length ? `Применены миграции: ${applied.join(', ')}` : 'Новых миграций нет');
  })
  .catch((err) => {
    console.error('Ошибка миграции:', err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
