import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { getPool } from './pool';

/**
 * Infrastructure: простейший механизм миграций.
 * Применяет SQL-файлы из каталога migrations/ по алфавиту, отслеживая прогресс в schema_migrations.
 */
export async function runMigrations(
  dir: string = join(__dirname, '..', '..', '..', 'migrations')
): Promise<void> {
  const pool = getPool();
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name       TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);

  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  for (const file of files) {
    const { rows } = await pool.query('SELECT 1 FROM schema_migrations WHERE name = $1', [file]);
    if (rows.length > 0) continue;

    const sql = readFileSync(join(dir, file), 'utf8');
    await pool.query(sql);
    await pool.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
    console.log(`Применена миграция: ${file}`);
  }
}

if (require.main === module) {
  runMigrations()
    .then(() => {
      console.log('Все миграции применены');
      process.exit(0);
    })
    .catch((err) => {
      console.error('Ошибка миграции:', err);
      process.exit(1);
    });
}
