import { buildApp } from './composition-root';
import { Database } from './shared/infrastructure/database';
import { migrate } from './shared/infrastructure/migrations';

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL environment variable is required');
  const port = Number(process.env.PORT ?? 3000);

  const db = Database.connect(databaseUrl);
  await migrate(db);

  const { app, ensureAdmin } = buildApp(db, { tokenSecret: process.env.TOKEN_SECRET ?? 'dev-secret-change-me' });
  if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
    await ensureAdmin.execute({
      email: process.env.ADMIN_EMAIL,
      password: process.env.ADMIN_PASSWORD,
      region: process.env.ADMIN_REGION ?? undefined,
    });
  }

  const server = app.listen(port, () => console.log(`order service listening on port ${port}`));
  const shutdown = () => server.close(() => void db.close().then(() => process.exit(0)));
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
