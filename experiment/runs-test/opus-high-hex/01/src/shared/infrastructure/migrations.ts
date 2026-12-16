import type { Database } from './Database';

export interface Migration {
  /** Уникальный идентификатор, например "catalog_001_products". */
  readonly id: string;
  readonly sql: string;
}

const MIGRATION_LOCK_KEY = 4206_0001;

/** Применяет ещё не применённые миграции (каждый контекст поставляет свои). */
export async function runMigrations(db: Database, migrations: readonly Migration[]): Promise<void> {
  await db.transaction(async () => {
    await db.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_LOCK_KEY]);
    await db.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      id text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    const applied = new Set((await db.query<{ id: string }>('SELECT id FROM schema_migrations')).map((r) => r.id));
    for (const migration of migrations) {
      if (applied.has(migration.id)) continue;
      await db.query(migration.sql);
      await db.query('INSERT INTO schema_migrations (id) VALUES ($1)', [migration.id]);
    }
  });
}
